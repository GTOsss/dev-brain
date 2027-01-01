/**
 * Агент OpenCode для сессионного режима RO (только чтение).
 *
 * Встроенный агент `plan` не гарантирует RO: он разрешает запись plan-файлов
 * и выполнение shell-команд по обычным правилам. Поэтому режим RO использует
 * собственного primary-агента с системным промптом и явными `deny` на все
 * мутирующие действия. Правила упорядочены (последнее совпавшее побеждает):
 * сначала общий `deny`, затем разрешения на чтение/поиск/вопросы и в конце
 * повторный `deny` для мутаций, чтобы запрет оставался последним даже при
 * слиянии с правилами проектного `opencode.json`.
 */
export const RO_AGENT_ID = 'dev-brain-ro';

export const RO_AGENT_SYSTEM_PROMPT = `Ты — помощник по проекту в режиме только чтения (RO).

Ты можешь читать и искать файлы проекта, задавать уточняющие вопросы и отвечать пользователю.
Ты НЕ можешь изменять, создавать, удалять или переименовывать файлы, запускать команды оболочки,
вызывать субагентов, выполнять код, получать доступ к файлам вне проекта или вызывать OpenCode API.

Если пользователь просит внести изменения, опиши их текстом или предложи патч/дифф прямо в ответе,
но сам ничего не меняй. Не пытайся обходить запреты другими инструментами или способами.

Отвечай на языке пользователя, опирайся на факты из прочитанных файлов и указывай пути к ним.`;

export interface OpencodePermissionRule {
  action: string;
  resource: string;
  effect: 'allow' | 'ask' | 'deny';
}

export const RO_ALLOWED_ACTIONS = [
  'read',
  'glob',
  'grep',
  'question',
  'skill',
  'webfetch',
  'websearch',
] as const;

export const RO_DENIED_ACTIONS = [
  // `edit` покрывает edit/write/patch.
  'edit',
  'shell',
  'subagent',
  'execute',
  'opencode_api',
  'external_directory',
  'generate_image',
] as const;

export const RO_AGENT_PERMISSIONS: OpencodePermissionRule[] = [
  { action: '*', resource: '*', effect: 'deny' },
  ...RO_ALLOWED_ACTIONS.map((action) => ({
    action,
    resource: '*',
    effect: 'allow' as const,
  })),
  ...RO_DENIED_ACTIONS.map((action) => ({
    action,
    resource: '*',
    effect: 'deny' as const,
  })),
];

/**
 * Правила сессии OpenCode для RO-прогона. В RO без safe mode разрешённые
 * чтения выполняются без подтверждений; при `safeMode + roMode` чтения требуют
 * подтверждения (как в safe mode, с `question` без подтверждения), а
 * запрещённые RO действия остаются `deny` — запрет идёт после `ask`.
 */
export function buildRoSessionPermissions(safeMode: boolean): OpencodePermissionRule[] {
  if (!safeMode) return RO_AGENT_PERMISSIONS;
  return [
    { action: '*', resource: '*', effect: 'ask' },
    { action: 'question', resource: '*', effect: 'allow' },
    ...RO_DENIED_ACTIONS.map((action) => ({
      action,
      resource: '*',
      effect: 'deny' as const,
    })),
  ];
}

export function buildRoAgentConfig(): Record<string, unknown> {
  return {
    [RO_AGENT_ID]: {
      mode: 'primary',
      system: RO_AGENT_SYSTEM_PROMPT,
      permissions: RO_AGENT_PERMISSIONS,
    },
  };
}
