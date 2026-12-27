interface FileTypeIconProps {
  name: string;
  type: 'directory' | 'file';
  expanded?: boolean;
  size?: number;
  className?: string;
}

interface FileVisual {
  fill: string;
  fold: string;
  label?: string;
  labelColor?: string;
  fontSize?: number;
  kind?: 'image' | 'archive';
  plain?: boolean;
}

const DEFAULT_VISUAL: FileVisual = {
  fill: '#6b7280',
  fold: '#4b5563',
  plain: true,
};

const EXTENSION_VISUALS: Record<string, FileVisual> = {
  ts: { fill: '#3178c6', fold: '#245b9a', label: 'TS', fontSize: 5.8 },
  mts: { fill: '#3178c6', fold: '#245b9a', label: 'TS', fontSize: 5.8 },
  cts: { fill: '#3178c6', fold: '#245b9a', label: 'TS', fontSize: 5.8 },
  tsx: { fill: '#3178c6', fold: '#245b9a', label: 'TSX', fontSize: 4.2 },
  js: { fill: '#eab308', fold: '#b8950a', label: 'JS', labelColor: '#1f2937', fontSize: 5.8 },
  mjs: { fill: '#eab308', fold: '#b8950a', label: 'JS', labelColor: '#1f2937', fontSize: 5.8 },
  cjs: { fill: '#eab308', fold: '#b8950a', label: 'JS', labelColor: '#1f2937', fontSize: 5.8 },
  jsx: { fill: '#eab308', fold: '#b8950a', label: 'JSX', labelColor: '#1f2937', fontSize: 4.2 },
  json: { fill: '#5f9e6e', fold: '#477b54', label: '{}', fontSize: 5.8 },
  jsonc: { fill: '#5f9e6e', fold: '#477b54', label: '{}', fontSize: 5.8 },
  css: { fill: '#8b5cf6', fold: '#6d3fd6', label: '#', fontSize: 7.2 },
  scss: { fill: '#ec4899', fold: '#be185d', label: '#', fontSize: 7.2 },
  sass: { fill: '#ec4899', fold: '#be185d', label: '#', fontSize: 7.2 },
  less: { fill: '#6366f1', fold: '#4338ca', label: '#', fontSize: 7.2 },
  html: { fill: '#f97316', fold: '#c2410c', label: '<>', fontSize: 4.8 },
  htm: { fill: '#f97316', fold: '#c2410c', label: '<>', fontSize: 4.8 },
  xml: { fill: '#f59e0b', fold: '#b45309', label: '<>', fontSize: 4.8 },
  md: { fill: '#3b82f6', fold: '#2563eb', label: 'MD', fontSize: 4.8 },
  mdx: { fill: '#3b82f6', fold: '#2563eb', label: 'MD', fontSize: 4.8 },
  markdown: { fill: '#3b82f6', fold: '#2563eb', label: 'MD', fontSize: 4.8 },
  vue: { fill: '#42b883', fold: '#2f855a', label: 'V', fontSize: 7 },
  svelte: { fill: '#ff3e00', fold: '#c23400', label: 'S', fontSize: 7 },
  py: { fill: '#3776ab', fold: '#2b5d8a', label: 'PY', fontSize: 5 },
  java: { fill: '#e76f00', fold: '#b85700', label: 'J', fontSize: 7 },
  kt: { fill: '#7f52ff', fold: '#5f3dc4', label: 'K', fontSize: 7 },
  kts: { fill: '#7f52ff', fold: '#5f3dc4', label: 'K', fontSize: 7 },
  go: { fill: '#00add8', fold: '#0086a8', label: 'GO', fontSize: 5 },
  rs: { fill: '#dea584', fold: '#b07b5a', label: 'RS', labelColor: '#1f2937', fontSize: 4.8 },
  php: { fill: '#777bb4', fold: '#5a5e94', label: 'PHP', fontSize: 4 },
  rb: { fill: '#cc342d', fold: '#9b2621', label: 'RB', fontSize: 5 },
  c: { fill: '#64748b', fold: '#475569', label: 'C', fontSize: 7 },
  h: { fill: '#64748b', fold: '#475569', label: 'H', fontSize: 7 },
  cpp: { fill: '#64748b', fold: '#475569', label: 'C+', fontSize: 5.4 },
  cc: { fill: '#64748b', fold: '#475569', label: 'C+', fontSize: 5.4 },
  hpp: { fill: '#64748b', fold: '#475569', label: 'H+', fontSize: 5.4 },
  cs: { fill: '#7f52ff', fold: '#5f3dc4', label: 'C#', fontSize: 5.6 },
  sh: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  bash: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  zsh: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  ps1: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  bat: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  cmd: { fill: '#4b5563', fold: '#374151', label: '>_', labelColor: '#a3e635', fontSize: 4.8 },
  yml: { fill: '#0891b2', fold: '#0e7490', label: 'Y', fontSize: 6.8 },
  yaml: { fill: '#0891b2', fold: '#0e7490', label: 'Y', fontSize: 6.8 },
  toml: { fill: '#0891b2', fold: '#0e7490', label: 'T', fontSize: 6.8 },
  ini: { fill: '#0891b2', fold: '#0e7490', label: 'I', fontSize: 6.8 },
  sql: { fill: '#0ea5e9', fold: '#0284c7', label: 'SQL', fontSize: 4.2 },
  png: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  jpg: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  jpeg: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  gif: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  webp: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  bmp: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  ico: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  avif: { fill: '#a855f7', fold: '#7e22ce', kind: 'image' },
  svg: { fill: '#f59e0b', fold: '#b45309', kind: 'image' },
  zip: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  rar: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  '7z': { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  tar: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  gz: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  bz2: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  xz: { fill: '#b45309', fold: '#92400e', kind: 'archive' },
  lock: { fill: '#64748b', fold: '#475569', label: 'L', fontSize: 6.8 },
};

function resolveFileVisual(name: string): FileVisual {
  const lowerName = name.toLowerCase();

  if (lowerName === 'dockerfile' || lowerName.startsWith('dockerfile.')) {
    return { fill: '#2496ed', fold: '#1b77bd', label: 'D', fontSize: 7 };
  }
  if (lowerName === 'makefile' || lowerName.startsWith('makefile.')) {
    return { fill: '#6b7280', fold: '#4b5563', label: 'MK', fontSize: 4.8 };
  }
  if (lowerName === '.env' || lowerName.startsWith('.env.')) {
    return { fill: '#ca8a04', fold: '#a16207', label: 'ENV', labelColor: '#1f2937', fontSize: 4 };
  }
  if (
    lowerName === '.gitignore' ||
    lowerName === '.gitattributes' ||
    lowerName === '.editorconfig' ||
    lowerName === '.npmrc' ||
    lowerName === '.prettierrc' ||
    lowerName === '.eslintrc'
  ) {
    return { fill: '#64748b', fold: '#475569', label: 'C', fontSize: 7 };
  }

  if (!lowerName.includes('.')) return DEFAULT_VISUAL;
  const extension = lowerName.slice(lowerName.lastIndexOf('.') + 1);
  return EXTENSION_VISUALS[extension] ?? DEFAULT_VISUAL;
}

export function FileTypeIcon({
  name,
  type,
  expanded = false,
  size = 16,
  className,
}: FileTypeIconProps) {
  if (type === 'directory') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        className={className}
        aria-hidden="true"
        focusable="false"
      >
        {expanded ? (
          <>
            <path
              d="M1.8 4c0-.55.45-1 1-1h3.1c.28 0 .55.12.74.34L8 4.7h5.2c.55 0 1 .45 1 1V8H1.8V4z"
              fill="#6f8fb8"
            />
            <path
              d="M2.6 7.2h12.2c.62 0 1.06.6.9 1.2l-1.2 4.2c-.12.43-.5.72-.95.72H2.9c-.55 0-1-.45-1-1V8.2c0-.55.45-1 1-1z"
              fill="#82a7d6"
            />
          </>
        ) : (
          <>
            <path
              d="M1.8 4c0-.55.45-1 1-1h3.1c.28 0 .55.12.74.34L8 4.7h5.2c.55 0 1 .45 1 1v6.8c0 .55-.45 1-1 1H2.8c-.55 0-1-.45-1-1V4z"
              fill="#7d8898"
            />
            <path
              d="M1.8 5.8h12.4v6.7c0 .55-.45 1-1 1H2.8c-.55 0-1-.45-1-1V5.8z"
              fill="#8d99aa"
            />
          </>
        )}
      </svg>
    );
  }

  const visual = resolveFileVisual(name);
  const labelY = 12;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M3.5 1.5h5.2L12.5 5.6v8.4c0 .55-.45 1-1 1h-8c-.55 0-1-.45-1-1V2.5c0-.55.45-1 1-1z"
        fill={visual.fill}
      />
      <path
        d="M8.7 1.5v3.6c0 .28.22.5.5.5h3.3z"
        fill={visual.fold}
      />

      {visual.kind === 'image' ? (
        <>
          <circle cx="5.9" cy="8.7" r="1.05" fill="#ffffff" opacity="0.9" />
          <path
            d="M4.4 12.1l2.3-2.7 1.5 1.5 1-1 1.7 2.2z"
            fill="#ffffff"
            opacity="0.9"
          />
        </>
      ) : visual.kind === 'archive' ? (
        <>
          <rect x="6.3" y="5.8" width="2.4" height="1" fill="#ffffff" opacity="0.9" />
          <rect x="6.7" y="7.2" width="1.6" height="1" fill="#ffffff" opacity="0.75" />
          <rect x="6.7" y="8.6" width="1.6" height="1" fill="#ffffff" opacity="0.6" />
          <rect x="6.7" y="10" width="1.6" height="1.4" fill="#ffffff" opacity="0.7" />
        </>
      ) : visual.label ? (
        <text
          x="7.6"
          y={labelY - 0.3}
          textAnchor="middle"
          fontSize={visual.fontSize ?? 5.5}
          fontWeight="700"
          fontFamily="'Segoe UI', Arial, sans-serif"
          fill={visual.labelColor ?? '#ffffff'}
        >
          {visual.label}
        </text>
      ) : visual.plain ? (
        <>
          <path
            d="M4.4 9.1h7M4.4 11.2h5"
            stroke="#d1d5db"
            strokeWidth="1"
            strokeLinecap="round"
            opacity="0.65"
          />
        </>
      ) : null}
    </svg>
  );
}
