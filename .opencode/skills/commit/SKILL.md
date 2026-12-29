---
name: Commit
description: Как коммитить изменения — Conventional Commits, описание на русском
---

Формат: `<type>(<scope>): <описание на русском>`

- `type`: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- `scope` — необязательный.
- Описание — кратко, со строчной буквы, без точки в конце.
- Breaking change: `!` после `type`/`scope` и `BREAKING CHANGE:` в теле.

```
feat(git): добавить панель коммитов
fix: исправить сохранение черновика коммита
```
