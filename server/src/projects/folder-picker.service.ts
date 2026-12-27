import { BadRequestException, Injectable } from '@nestjs/common';
import { spawn } from 'child_process';

/**
 * Показывает нативный диалог выбора папки Windows.
 * Сервер и WebUI работают на одной машине, поэтому путь, выбранный
 * в системном проводнике, сразу доступен бэкенду как директория проекта.
 */
@Injectable()
export class FolderPickerService {
  pickFolder(initialPath?: string): Promise<string | null> {
    if (process.platform !== 'win32') {
      throw new BadRequestException(
        'Системный диалог выбора папки поддерживается только в Windows',
      );
    }

    // Используем OpenFileDialog в режиме выбора папки: в отличие от старого
    // FolderBrowserDialog он показывает привычное современное окно проводника
    // с закреплёнными папками, быстрым доступом и дисками.
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.StartPosition = 'Manual'
$owner.Location = New-Object System.Drawing.Point(-32000, -32000)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = 'None'
$owner.Show()
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = 'Выберите папку проекта'
$dialog.ValidateNames = $false
$dialog.CheckFileExists = $false
$dialog.CheckPathExists = $true
$dialog.FileName = 'Folder Selection.'
$dialog.Filter = 'Папка|*.this.is.folder'
$dialog.FilterIndex = 1
if (-not [string]::IsNullOrWhiteSpace($env:AI_IDE_PICKER_INITIAL)) {
  $dialog.InitialDirectory = $env:AI_IDE_PICKER_INITIAL
}
$result = $dialog.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  $selected = $dialog.FileName
  if (Test-Path -LiteralPath $selected -PathType Container) {
    [Console]::Out.Write($selected)
  } else {
    $dir = [System.IO.Path]::GetDirectoryName($selected)
    if ($dir -and (Test-Path -LiteralPath $dir -PathType Container)) {
      [Console]::Out.Write($dir)
    }
  }
}
`;

    const encoded = Buffer.from(script, 'utf16le').toString('base64');

    return new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        {
          windowsHide: true,
          env: { ...process.env, AI_IDE_PICKER_INITIAL: initialPath ?? '' },
        },
      );

      let stdout = '';
      let stderr = '';
      child.stdout.on('error', () => undefined);
      child.stderr.on('error', () => undefined);
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        reject(
          new BadRequestException(`Не удалось открыть системный диалог: ${error.message}`),
        );
      });
      child.on('close', (code) => {
        if (code === 0) {
          const selected = stdout.trim();
          resolve(selected || null);
          return;
        }
        reject(
          new BadRequestException(
            `Не удалось открыть системный диалог выбора папки${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
          ),
        );
      });
    });
  }
}
