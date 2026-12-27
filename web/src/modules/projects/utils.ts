export function joinProjectPath(projectPath: string, relativePath: string): string {
  if (!relativePath) return projectPath;
  const separator = projectPath.includes('\\') ? '\\' : '/';
  const root = projectPath.replace(/[\\/]+$/, '');
  return `${root}${separator}${relativePath.replace(/\//g, separator)}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
