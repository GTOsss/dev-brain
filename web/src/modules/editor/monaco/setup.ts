import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import {
  buildSemanticTokenRules,
  buildSyntheticStyleRules,
  type TextMateTheme,
  type TextMateTokenColorRule,
  type TextMateSemanticColorRule,
} from '../languages/textmateTheme';

export { monaco };
export type { TextMateTheme, TextMateTokenColorRule, TextMateSemanticColorRule };

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

if (typeof self !== 'undefined') {
  (self as unknown as { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = {
    getWorker() {
      return new EditorWorker();
    },
  };
}

/**
 * Палитра взята из официальной темы JetBrains «Dark purple»
 * (https://github.com/OlyaB/DarkPurpleTheme, MIT):
 *   DarkPurple.theme.json + themes/darkPurpleScheme.xml
 *
 * Схема наследуется от Darcula, поэтому ниже учтены значения, которые
 * Dark Purple не переопределяет напрямую, а берёт из родительской схемы.
 * Основные атрибуты:
 *   TEXT/DEFAULT_IDENTIFIER #c9c9d1, фон редактора #1d1d26,
 *   DEFAULT_KEYWORD #e0957b, DEFAULT_STRING #62a362, DEFAULT_NUMBER #4dacf0,
 *   DEFAULT_FUNCTION_DECLARATION #c7a65d, DEFAULT_FUNCTION_CALL #c9c9d1,
 *   DEFAULT_INSTANCE_FIELD/STATIC_FIELD/CONSTANT #93a6f5 (static — italic),
 *   DEFAULT_METADATA #85a658, DEFAULT_LINE/BLOCK_COMMENT #676773,
 *   DEFAULT_DOC_COMMENT #5a6e5a italic, DEFAULT_DOC_COMMENT_TAG_VALUE #8c6154,
 *   DEFAULT_COMMA/SEMICOLON #e0957b bold, DEFAULT_OPERATION_SIGN #c9c9d1,
 *   TYPE_PARAMETER_NAME_ATTRIBUTES #37cccc, HTML_ATTRIBUTE_NAME #ffffff.
 */
const P = {
  text: '#c9c9d1',
  background: '#1d1d26',
  gutter: '#20202b',
  lineHighlight: '#242433',
  selection: '#214283',
  caret: '#ffffff',
  keyword: '#e0957b',
  string: '#62a362',
  number: '#4dacf0',
  functionDeclaration: '#c7a65d',
  field: '#93a6f5',
  metadata: '#85a658',
  comment: '#676773',
  docComment: '#5a6e5a',
  docTagValue: '#8c6154',
  typeParameter: '#37cccc',
  tagName: '#c7a65d',
  component: '#26bda4',
  error: '#dd3962',
  warning: '#caba2d',
  info: '#4dacf0',
  link: '#50afde',
  regexpMeta: '#cc7832',
  regexpCharClass: '#e8bf6a',
  cssKeyword: '#e67e5c',
} as const;

export const DARK_PURPLE_THEME: TextMateTheme = {
  name: 'Dark purple',
  type: 'dark',
  colors: {
    'editor.background': P.background,
    'editor.foreground': P.text,
    'editorLineNumber.foreground': '#575566',
    'editorLineNumber.activeForeground': '#575566',
    'editorCursor.foreground': P.caret,
    // В официальной схеме SELECTION_BACKGROUND не переопределён и наследуется от Darcula.
    'editor.selectionBackground': P.selection,
    'editor.inactiveSelectionBackground': '#3d3952',
    'editor.lineHighlightBackground': P.lineHighlight,
    'editorIndentGuide.background1': '#393747',
    'editorIndentGuide.activeBackground1': '#424052',
    'editorBracketHighlight.foreground1': '#e0957b',
    'editorBracketHighlight.foreground2': '#93a6f5',
    'editorBracketHighlight.foreground3': '#c7a65d',
    'editorGutter.background': P.gutter,
    'editorWidget.background': '#2c2c3b',
    'editorWidget.border': '#4e4c63',
    'editorSuggestWidget.background': '#2c2c3b',
    'editorSuggestWidget.border': '#4e4c63',
    'editorSuggestWidget.selectedBackground': '#623380',
    'editorSuggestWidget.highlightForeground': '#ed94ff',
    'editorHoverWidget.background': '#2c2c3b',
    'editorHoverWidget.border': '#4e4c63',
    'editorError.foreground': P.error,
    'editorWarning.foreground': P.warning,
    'editorInfo.foreground': P.info,
    'editorBracketMatch.background': '#4e4766',
    'editorBracketMatch.border': '#786f94',
    'editor.findMatchBackground': '#5c3d7a',
    'editor.findMatchHighlightBackground': '#cca92966',
    'editor.inlayHint.foreground': '#6d6a80',
    'editor.inlayHint.background': '#1d1d2600',
    'editorStickyScroll.background': P.background,
    'editorStickyScrollHover.background': '#2c2c3b',
    'scrollbarSlider.background': '#3d395280',
    'scrollbarSlider.hoverBackground': '#4e4c63aa',
    'scrollbarSlider.activeBackground': '#5d4766cc',
    'editorOverviewRuler.border': '#00000000',
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
      settings: { foreground: P.comment },
    },
    {
      scope: ['comment.block.documentation', 'comment.line.documentation', 'comment.block.javadoc'],
      settings: { foreground: P.docComment, fontStyle: 'italic' },
    },
    {
      scope: [
        'storage.type.class.jsdoc',
        'keyword.other.documentation',
        'punctuation.definition.block.tag.jsdoc',
        'entity.name.tag.inline.jsdoc',
        'entity.name.type.instance.jsdoc',
      ],
      settings: { foreground: P.docComment, fontStyle: 'italic' },
    },
    {
      scope: ['variable.other.jsdoc', 'variable.other.member.jsdoc', 'comment.block.documentation constant.language'],
      settings: { foreground: P.docTagValue },
    },
    {
      scope: ['variable.other.description.jsdoc', 'constant.other.description.jsdoc'],
      settings: { foreground: P.docComment },
    },
    {
      scope: ['variable.other.link.underline.jsdoc', 'constant.other.email.link.underline.jsdoc'],
      settings: { foreground: P.link, fontStyle: 'underline' },
    },
    {
      scope: [
        'keyword',
        'keyword.control',
        'keyword.other',
        'storage',
        'storage.type',
        'storage.modifier',
        'keyword.operator.new',
        'keyword.operator.delete',
        'keyword.operator.typeof',
        'keyword.operator.void',
        'keyword.operator.in',
        'keyword.operator.instanceof',
        'keyword.operator.expression',
        'variable.language.this',
        'variable.language.super',
      ],
      settings: { foreground: P.keyword },
    },
    {
      scope: [
        'constant.language',
        'constant.language.boolean',
        'constant.language.null',
        'constant.language.undefined',
        'constant.language.infinity',
        'constant.language.nan',
      ],
      settings: { foreground: P.keyword },
    },
    {
      scope: [
        'string',
        'punctuation.definition.string',
        'string.quoted',
        'string.template',
        'string.unquoted',
        'string.regexp',
      ],
      settings: { foreground: P.string },
    },
    {
      scope: [
        'constant.character.escape',
        'punctuation.definition.template-expression',
        'punctuation.definition.template-expression.begin',
        'punctuation.definition.template-expression.end',
      ],
      settings: { foreground: P.keyword },
    },
    {
      scope: ['constant.numeric'],
      settings: { foreground: P.number },
    },
    {
      scope: [
        'constant',
        'constant.other',
        'variable.other.enummember',
        'support.constant',
      ],
      settings: { foreground: P.field },
    },
    {
      scope: [
        'entity.name.function',
        'entity.name.method',
        'support.function',
      ],
      settings: { foreground: P.functionDeclaration },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.name.interface',
        'entity.name.struct',
        'entity.name.enum',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
      ],
      settings: { foreground: P.text },
    },
    {
      scope: [
        'support.type.primitive',
        'support.type.builtin',
      ],
      settings: { foreground: P.keyword },
    },
    {
      scope: [
        'entity.name.type.parameter',
        'meta.type.parameters entity.name.type',
        'variable.type.parameter',
      ],
      settings: { foreground: P.typeParameter },
    },
    {
      scope: [
        'variable',
        'variable.other',
        'variable.other.readwrite',
        'meta.definition.variable.name',
        'variable.parameter',
        'variable.other.parameter',
      ],
      settings: { foreground: P.text },
    },
    {
      scope: [
        'variable.other.property',
        'variable.other.object.property',
        'variable.object.property',
        'variable.other.constant.property',
        'variable.other.constant.object.property',
        'support.type.property-name',
        'support.variable.property',
        'punctuation.support.type.property-name',
        'meta.object-literal.key',
      ],
      settings: { foreground: P.field },
    },
    {
      scope: ['entity.name.label'],
      settings: { foreground: P.text, fontStyle: 'bold underline' },
    },
    {
      // JSX/HTML-теги: в WebStorm имя тега и угловые скобки золотистые, а не цвета ключевых слов.
      scope: [
        'entity.name.tag',
        'punctuation.definition.tag',
      ],
      settings: { foreground: P.tagName },
    },
    {
      // Компоненты (<AppRouter />) в WebStorm выделяются отдельным бирюзовым цветом.
      scope: ['support.class.component'],
      settings: { foreground: P.component },
    },
    {
      // Текст внутри JSX-детей (<div>Загрузка…</div>) — обычный цвет текста,
      // а не цвет тега: scope meta.jsx.children вложен в meta.tag.
      scope: ['meta.jsx.children'],
      settings: { foreground: P.text },
    },
    {
      scope: ['constant.character.entity', 'punctuation.definition.entity'],
      settings: { foreground: P.info },
    },
    {
      scope: ['entity.other.attribute-name', 'meta.attribute', 'entity.other.attribute-name.tsx'],
      settings: { foreground: '#ffffff' },
    },
    {
      scope: [
        'entity.name.function.decorator',
        'meta.decorator entity.name.function',
        'meta.decorator punctuation.decorator',
        'punctuation.decorator',
        'meta.annotation',
      ],
      settings: { foreground: P.metadata },
    },
    {
      scope: ['keyword.operator', 'punctuation', 'punctuation.separator', 'punctuation.terminator'],
      settings: { foreground: P.text },
    },
    {
      scope: [
        'punctuation.separator.comma',
        'punctuation.separator.parameter',
        'punctuation.separator.list',
        'punctuation.separator.array',
        'punctuation.separator.dictionary.pair',
        'punctuation.separator.dictionary.key-value',
        'punctuation.terminator.statement',
      ],
      settings: { foreground: P.keyword, fontStyle: 'bold' },
    },
    {
      scope: ['constant.other.character-class'],
      settings: { foreground: P.regexpCharClass },
    },
    {
      scope: ['keyword.operator.quantifier.regexp'],
      settings: { foreground: P.number },
    },
    {
      scope: [
        'keyword.operator.or.regexp',
        'keyword.control.anchor.regexp',
        'keyword.operator.negation.regexp',
      ],
      settings: { foreground: P.regexpMeta },
    },
    {
      scope: ['string.regexp keyword.other'],
      settings: { foreground: P.text, fontStyle: 'italic' },
    },
    {
      scope: ['entity.name.namespace', 'entity.name.module', 'entity.name.scope-resolution', 'support.module'],
      settings: { foreground: P.text },
    },
    {
      scope: ['support.variable', 'meta.preprocessor', 'keyword.control.directive', 'entity.name.import'],
      settings: { foreground: P.keyword },
    },
    {
      scope: ['invalid', 'invalid.illegal'],
      settings: { foreground: P.error },
    },
    {
      scope: ['markup.heading', 'entity.name.section.markdown'],
      settings: { foreground: P.keyword, fontStyle: 'bold' },
    },
    {
      scope: ['markup.bold'],
      settings: { fontStyle: 'bold' },
    },
    {
      scope: ['markup.italic'],
      settings: { fontStyle: 'italic' },
    },
    {
      scope: ['markup.underline.link', 'string.other.link'],
      settings: { foreground: P.link, fontStyle: 'underline' },
    },
    {
      scope: ['markup.inserted', 'markup.inserted.diff'],
      settings: { foreground: P.string },
    },
    {
      scope: ['markup.deleted', 'markup.deleted.diff'],
      settings: { foreground: P.error },
    },
    {
      scope: ['markup.changed', 'markup.changed.diff'],
      settings: { foreground: P.functionDeclaration },
    },
    {
      scope: ['markup.inline.raw', 'markup.raw'],
      settings: { foreground: P.string },
    },
    {
      scope: ['meta.diff.header', 'meta.diff.index'],
      settings: { foreground: P.text },
    },
    {
      scope: ['meta.embedded.block', 'meta.embedded.line'],
      settings: { foreground: P.text },
    },
    // Языки, которых нет в официальной XML-схеме Dark Purple, но чьи цвета
    // напрямую следуют из её атрибутов (CSS.KEYWORD #e67e5c, REGEXP.* и т.д.).
    {
      scope: ['entity.name.tag.css', 'support.type.property-name.css'],
      settings: { foreground: P.cssKeyword },
    },
  ],
  semanticTokenColors: [
    { scope: 'namespace', settings: { foreground: P.text } },
    { scope: 'type', settings: { foreground: P.text } },
    { scope: 'class', settings: { foreground: P.text } },
    { scope: 'enum', settings: { foreground: P.text } },
    { scope: 'interface', settings: { foreground: P.text } },
    { scope: 'struct', settings: { foreground: P.text } },
    { scope: 'typeParameter', settings: { foreground: P.typeParameter } },
    { scope: 'parameter', settings: { foreground: P.text } },
    { scope: 'variable', settings: { foreground: P.text } },
    { scope: 'property', settings: { foreground: P.field } },
    { scope: 'enumMember', settings: { foreground: P.field } },
    { scope: 'event', settings: { foreground: P.text } },
    // В WebStorm/TypeScript вызовы функций и методов используют цвет объявления.
    { scope: 'function', settings: { foreground: P.functionDeclaration } },
    { scope: 'method', settings: { foreground: P.functionDeclaration } },
    { scope: 'macro', settings: { foreground: P.metadata } },
    { scope: 'keyword', settings: { foreground: P.keyword } },
    { scope: 'modifier', settings: { foreground: P.keyword } },
    { scope: 'comment', settings: { foreground: P.comment } },
    { scope: 'string', settings: { foreground: P.string } },
    { scope: 'number', settings: { foreground: P.number } },
    { scope: 'regexp', settings: { foreground: P.string } },
    { scope: 'operator', settings: { foreground: P.text } },
    { scope: 'decorator', settings: { foreground: P.metadata } },
    { scope: 'label', settings: { foreground: P.text, fontStyle: 'bold' } },
    // Модификаторы — строго после базовых типов: правила с модификаторами наследуются от базового типа.
    { scope: 'namespace.declaration', settings: { foreground: P.text } },
    { scope: 'type.declaration', settings: { foreground: P.text } },
    { scope: 'class.declaration', settings: { foreground: P.text } },
    { scope: 'interface.declaration', settings: { foreground: P.text } },
    { scope: 'enum.declaration', settings: { foreground: P.text } },
    { scope: 'enumMember.declaration', settings: { foreground: P.field } },
    { scope: 'typeParameter.declaration', settings: { foreground: P.typeParameter } },
    { scope: 'parameter.declaration', settings: { foreground: P.text } },
    { scope: 'parameter.defaultLibrary', settings: { foreground: P.text } },
    { scope: 'variable.declaration', settings: { foreground: P.text } },
    // const/readonly-переменные в JS/TS остаются обычными идентификаторами (DEFAULT_LOCAL_VARIABLE → IDENTIFIER).
    { scope: 'variable.readonly', settings: { foreground: P.text } },
    { scope: 'variable.defaultLibrary', settings: { foreground: P.text, fontStyle: 'italic' } },
    { scope: 'variable.static', settings: { foreground: P.field, fontStyle: 'italic' } },
    { scope: 'property.declaration', settings: { foreground: P.field } },
    { scope: 'property.readonly', settings: { foreground: P.field } },
    { scope: 'property.defaultLibrary', settings: { foreground: P.field } },
    { scope: 'property.static', settings: { foreground: P.field, fontStyle: 'italic' } },
    { scope: 'function.declaration', settings: { foreground: P.functionDeclaration } },
    { scope: 'function.definition', settings: { foreground: P.functionDeclaration } },
    { scope: 'function.defaultLibrary', settings: { foreground: P.functionDeclaration } },
    { scope: 'method.declaration', settings: { foreground: P.functionDeclaration } },
    { scope: 'method.definition', settings: { foreground: P.functionDeclaration } },
    { scope: 'method.static', settings: { foreground: P.functionDeclaration, fontStyle: 'italic' } },
    { scope: 'method.defaultLibrary', settings: { foreground: P.functionDeclaration } },
    { scope: 'decorator.declaration', settings: { foreground: P.metadata } },
    { scope: 'comment.documentation', settings: { foreground: P.docComment, fontStyle: 'italic' } },
  ],
};

export const HIGH_CONTRAST_THEME: TextMateTheme = {
  ...DARK_PURPLE_THEME,
  name: 'Dark purple High contrast',
  colors: {
    ...DARK_PURPLE_THEME.colors,
    'editor.background': '#14141c',
    'editorGutter.background': '#14141c',
    'editor.lineHighlightBackground': '#1d1d29',
    'editorWidget.background': '#20202c',
    'editorSuggestWidget.background': '#20202c',
    'editorHoverWidget.background': '#20202c',
    'editorStickyScroll.background': '#14141c',
  },
};

/** Совместимость: старое имя темы по умолчанию. */
export const JETBRAINS_DARK_THEME = DARK_PURPLE_THEME;

export function getEditorTheme(themeName: string | undefined): TextMateTheme {
  return themeName === 'dev-brain-contrast' ? HIGH_CONTRAST_THEME : DARK_PURPLE_THEME;
}

/** Генерирует правила Monaco-темы из TextMate-темы на лету. */
export function generateMonacoThemeRules(theme: TextMateTheme): monaco.editor.ITokenThemeRule[] {
  const rules: monaco.editor.ITokenThemeRule[] = [];
  const seen = new Set<string>();
  for (const entry of theme.tokenColors) {
    const scopes = Array.isArray(entry.scope)
      ? entry.scope
      : entry.scope
        ? [entry.scope]
        : [];
    const foreground = entry.settings?.foreground?.replace(/^#/, '');
    const fontStyle = entry.settings?.fontStyle;
    const background = entry.settings?.background?.replace(/^#/, '');
    for (const rawScope of scopes) {
      const scope = rawScope.trim();
      if (!scope || scope.startsWith('source.') || /\s/.test(scope)) continue;
      const key = `${scope}|${foreground ?? ''}|${fontStyle ?? ''}|${background ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rules.push({
        token: scope,
        ...(foreground ? { foreground } : {}),
        ...(background ? { background } : {}),
        ...(fontStyle ? { fontStyle } : {}),
      });
    }
  }
  return rules;
}

export function buildMonacoThemeData(theme: TextMateTheme): monaco.editor.IStandaloneThemeData {
  return {
    base: theme.type === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      ...generateMonacoThemeRules(theme),
      ...buildSyntheticStyleRules(theme),
      ...buildSemanticTokenRules(theme),
    ],
    colors: { ...theme.colors },
  };
}

let themesDefined = false;
export function defineEditorThemes() {
  if (themesDefined) return;
  themesDefined = true;
  try {
    monaco.editor.defineTheme('dev-brain-dark', buildMonacoThemeData(DARK_PURPLE_THEME));
    monaco.editor.defineTheme('dev-brain-contrast', buildMonacoThemeData(HIGH_CONTRAST_THEME));
  } catch (error) {
    console.warn('[editor] Не удалось определить темы Monaco', error);
  }
}

export function applyEditorTheme(themeName: string | undefined) {
  defineEditorThemes();
  const name = themeName === 'dev-brain-contrast' ? 'dev-brain-contrast' : 'dev-brain-dark';
  monaco.editor.setTheme(name);
}
