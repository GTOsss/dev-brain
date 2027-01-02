use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{Manager, RunEvent};

const RUNTIME_URL_ENV: &str = "DEV_BRAIN_DESKTOP_URL";

struct RuntimeProcess(Mutex<Option<Child>>);

fn runtime_url_from_env() -> Option<tauri::Url> {
    let raw = std::env::var(RUNTIME_URL_ENV).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    match tauri::Url::parse(trimmed) {
        Ok(url) => {
            let scheme_ok = matches!(url.scheme(), "http" | "https");
            let host_ok = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
            if scheme_ok && host_ok {
                Some(url)
            } else {
                eprintln!(
                    "{RUNTIME_URL_ENV} ignored: only loopback http(s) URLs are allowed (got {trimmed})"
                );
                None
            }
        }
        Err(error) => {
            eprintln!("{RUNTIME_URL_ENV} ignored: invalid URL ({error})");
            None
        }
    }
}

fn has_runtime_entry(dir: &Path) -> bool {
    dir.join("scripts").join("desktop-entry.mjs").is_file()
}

/// Tauri отдаёт `resource_dir()` в канонизированном Windows-виде `\\?\C:\...`.
/// Node.js не принимает такой путь как аргумент скрипта (`EISDIR: lstat 'C:'`),
/// поэтому снимаем verbatim-префикс перед передачей путей в `node.exe`.
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.as_os_str().to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

/// Ищет каталог встроенного runtime в ресурсах приложения (разные варианты
/// раскладки Tauri/NSIS/MSI).
fn resolve_runtime_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(configured) = std::env::var("DEV_BRAIN_RUNTIME_DIR") {
        if !configured.trim().is_empty() {
            candidates.push(PathBuf::from(configured.trim()));
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("runtime"));
        candidates.push(resource_dir.join("resources").join("runtime"));
        candidates.push(resource_dir.join("runtime").join("runtime"));
        candidates.push(resource_dir.join("resources").join("runtime").join("runtime"));
        if let Some(parent) = resource_dir.parent() {
            candidates.push(parent.join("resources").join("runtime"));
            candidates.push(parent.join("runtime"));
        }
    }
    if let Ok(exe_dir) = app.path().executable_dir() {
        candidates.push(exe_dir.join("runtime"));
        candidates.push(exe_dir.join("resources").join("runtime"));
    }
    candidates
        .into_iter()
        .map(strip_verbatim_prefix)
        .find(|dir| has_runtime_entry(dir))
}

fn node_binary(runtime_dir: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let bundled = runtime_dir.join(name);
    if bundled.is_file() {
        return Some(bundled);
    }
    None
}

fn spawn_runtime(runtime_dir: &Path) -> Result<Child, String> {
    let node = node_binary(runtime_dir)
        .ok_or_else(|| format!("Встроенный Node.js не найден в {}", runtime_dir.display()))?;
    let entry = runtime_dir.join("scripts").join("desktop-entry.mjs");
    let mut command = Command::new(node);
    command
        .arg(entry)
        .current_dir(runtime_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map_err(|error| format!("Не удалось запустить runtime: {error}"))
}

fn kill_runtime(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<RuntimeProcess>() else {
        return;
    };
    let Ok(mut guard) = state.0.lock() else {
        return;
    };
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(not(windows))]
        {
            let _ = child.kill();
        }
        let _ = child.wait();
    }
}

fn navigate_main(app: &tauri::AppHandle, url: &str) {
    match tauri::Url::parse(url) {
        Ok(parsed) => match app.get_webview_window("main") {
            Some(window) => {
                if let Err(error) = window.navigate(parsed) {
                    eprintln!("Failed to open runtime URL in desktop window: {error}");
                }
            }
            None => eprintln!("Main window not found; cannot apply runtime URL"),
        },
        Err(error) => eprintln!("Invalid runtime URL {url}: {error}"),
    }
}

fn start_packaged_runtime(app: &tauri::AppHandle, runtime_dir: &Path) {
    let mut child = match spawn_runtime(runtime_dir) {
        Ok(child) => child,
        Err(error) => {
            eprintln!("{error}");
            return;
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    if let Some(state) = app.try_state::<RuntimeProcess>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(child);
        }
    }

    if let Some(stderr) = stderr {
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("{line}");
            }
        });
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        let Some(stdout) = stdout else {
            return;
        };
        let mut ready = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(url) = line.strip_prefix("DEV_BRAIN_READY ") {
                let url = url.trim();
                if !url.is_empty() {
                    ready = true;
                    navigate_main(&app_handle, url);
                }
            } else {
                eprintln!("{line}");
            }
        }
        if !ready {
            eprintln!("Runtime завершился до сообщения о готовности");
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(RuntimeProcess(Mutex::new(None)))
        .setup(|app| {
            let app_handle = app.handle().clone();
            if let Some(url) = runtime_url_from_env() {
                match app.get_webview_window("main") {
                    Some(window) => {
                        if let Err(error) = window.navigate(url) {
                            eprintln!("Failed to open runtime URL in desktop window: {error}");
                        }
                    }
                    None => eprintln!("Main window not found; cannot apply {RUNTIME_URL_ENV}"),
                }
            } else if let Some(runtime_dir) = resolve_runtime_dir(&app_handle) {
                start_packaged_runtime(&app_handle, &runtime_dir);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                kill_runtime(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Dev Brain")
        .run(|app_handle, event| match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                kill_runtime(app_handle);
            }
            _ => {}
        });
}
