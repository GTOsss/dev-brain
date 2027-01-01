import { Fragment } from 'react';

interface AltMnemonicTextProps {
  text: string;
  /** Буква-мнемоника, которую нужно подчеркнуть при удержании Alt. */
  mnemonic?: string;
  show: boolean;
}

/** Текст с подчёркнутой буквой-мнемоникой, пока пользователь удерживает Alt. */
export function AltMnemonicText({ text, mnemonic, show }: AltMnemonicTextProps) {
  if (!show || !mnemonic) return <>{text}</>;
  const index = text.indexOf(mnemonic);
  if (index < 0) return <>{text}</>;
  return (
    <Fragment>
      {text.slice(0, index)}
      <u data-alt-mnemonic="true" className="underline decoration-1 underline-offset-2">
        {text[index]}
      </u>
      {text.slice(index + 1)}
    </Fragment>
  );
}
