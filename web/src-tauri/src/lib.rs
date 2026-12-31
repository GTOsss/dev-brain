use tauri::Manager;

const RUNTIME_URL_ENV: &str = "DEV_BRAIN_DESKTOP_URL";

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(url) = runtime_url_from_env() {
                match app.get_webview_window("main") {
                    Some(window) => {
                        if let Err(error) = window.navigate(url) {
                            eprintln!("Failed to open runtime URL in desktop window: {error}");
                        }
                    }
                    None => eprintln!("Main window not found; cannot apply {RUNTIME_URL_ENV}"),
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Dev Brain");
}
