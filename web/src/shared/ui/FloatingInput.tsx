import { InputHTMLAttributes, useId } from 'react';

type FloatingInputProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  wrapperClassName?: string;
};

export function FloatingInput({
  label,
  placeholder,
  wrapperClassName = '',
  className = '',
  id,
  ...props
}: FloatingInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hasPlaceholder = placeholder !== undefined && placeholder !== '';

  const baseInput =
    'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20';

  if (hasPlaceholder) {
    return (
      <div className={`flex flex-col gap-1 ${wrapperClassName}`}>
        <label htmlFor={inputId} className="text-xs font-medium text-slate-600">
          {label}
        </label>
        <input
          id={inputId}
          placeholder={placeholder}
          className={`${baseInput} ${className}`}
          {...props}
        />
      </div>
    );
  }

  return (
    <div className={`relative ${wrapperClassName}`}>
      <input
        id={inputId}
        placeholder=" "
        className={`peer ${baseInput} ${className}`}
        {...props}
      />
      <label
        htmlFor={inputId}
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 bg-white px-1 text-sm text-slate-400 transition-all peer-focus:-top-2 peer-focus:translate-y-0 peer-focus:text-xs peer-focus:text-blue-600 peer-[:not(:placeholder-shown)]:-top-2 peer-[:not(:placeholder-shown)]:translate-y-0 peer-[:not(:placeholder-shown)]:text-xs peer-[:not(:placeholder-shown)]:text-slate-500"
      >
        {label}
      </label>
    </div>
  );
}
