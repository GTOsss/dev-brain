# Changelog

## [0.10.1] - 2027-01-02

- [`a82b82c`](https://github.com/GTOsss/dev-brain/commit/a82b82cec8292477f8860311885e6d0fecc73c4b) — chore(release): подготовить релиз 0.10.0
- [`4729e94`](https://github.com/GTOsss/dev-brain/commit/4729e9446a05a693e03fd8965d767e90dadd4cd7) — fix(packaging): очищать старые установщики перед сборкой
- [`f5a81e3`](https://github.com/GTOsss/dev-brain/commit/f5a81e31e1493450906b49fd78329e5522b93b76) — fix(packaging): нормализовать пути ресурсов runtime для Windows
  Tauri resource_dir() возвращает канонизированный \\?\ путь, из-за чего node.exe падал на запуске desktop-entry.mjs (EISDIR: lstat 'C:') и установленное приложение не поднимало backend. Снимаем verbatim-префикс перед поиском и запуском runtime.

## [0.10.0] - 2027-01-02

- [`d4b7bcc`](https://github.com/GTOsss/dev-brain/commit/d4b7bcccd050d734f45eefcb9ded089c289d456a) — chore(release): зафиксировать релизные заметки 0.9.1
- [`11e0c6a`](https://github.com/GTOsss/dev-brain/commit/11e0c6ab077edf3a86501fb9df7c26e80981433d) — feat(db): добавить перенос данных из PostgreSQL в SQLite
- [`3e23821`](https://github.com/GTOsss/dev-brain/commit/3e238215e6e08a915293ecc208344d308d573906) — fix(packaging): исправить сборку Windows-инсталлятора

## [0.9.1] - 2027-01-02

- [`daf5712`](https://github.com/GTOsss/dev-brain/commit/daf57124bb4fc78a8d1c8621c8686424be5df4da) — chore(release): подготовить релиз 0.9.0
- [`c907648`](https://github.com/GTOsss/dev-brain/commit/c907648e2a498032bdc61ba2f257dc8a229441ee) — chore(gitignore): добавить sqlite- и todo-файлы в игнорируемые

## [0.9.0] - 2027-01-02

- [`c776a63`](https://github.com/GTOsss/dev-brain/commit/c776a63fe32c9876bfbd7cec251d283b37e48421) — chore(release): подготовить релиз 0.8.1
- [`d341195`](https://github.com/GTOsss/dev-brain/commit/d34119588de9ae290bb348f59aa00b3849316f3b) — chore(tasks): добавить задачу о настраиваемом приглушении ui при смене фокуса
- [`6d6910f`](https://github.com/GTOsss/dev-brain/commit/6d6910f0d2e6ef615d08cd3ccf4b5861333471da) — chore: настраиваемое приглушение UI при изменении фокуса [t-20270102-101937]
- [`4859c4e`](https://github.com/GTOsss/dev-brain/commit/4859c4e7418fabe5848e9a7eedd693d451842f94) — chore: aI-сессии компактный view для свитчей и кнопок [t-20270102-003539]
- [`47eb0c7`](https://github.com/GTOsss/dev-brain/commit/47eb0c7b845a1a683bf257c2aeb9282c5b1d2d30) — docs(task-manager): добавить задачу о windows-инсталляторе с публикацией в github releases
- [`47c7441`](https://github.com/GTOsss/dev-brain/commit/47c744144cee6ccb9dcd1ce0d89189bb435c458a) — chore(task): вернуть задачу в черновик и уточнить подход к подсветке
- [`b8629f8`](https://github.com/GTOsss/dev-brain/commit/b8629f8392ad86715e2f81f1630a81bfd3ce8cfb) — chore: должна быть возможность запуска AI-сессии сразу из раздела спека-и-задачи [t-20270102-002655]
- [`322ff6e`](https://github.com/GTOsss/dev-brain/commit/322ff6e610d21a4a47205a79ac1f945de960e0f8) — feat(settings): настраиваемое приглушение UI при изменении фокуса [t-20270102-101937]
- [`40dd598`](https://github.com/GTOsss/dev-brain/commit/40dd598151b40c034fe107e0ea0c6f048efebf57) — feat(settings): настраиваемое приглушение UI при изменении фокуса [t-20270102-101937]
- [`a7ccdc8`](https://github.com/GTOsss/dev-brain/commit/a7ccdc835fa25db0a498f8b4f1eb1055e9e7de68) — chore: при alt + insert порядок предлагаемых сущностей задача, спека, директория [t-20270102-002320]
- [`cb8e85b`](https://github.com/GTOsss/dev-brain/commit/cb8e85b910b7676ba85db65cd3b00d1900377776) — feat(ui): настраиваемая подсветка активной зоны рабочей области по фокусу [t-20270102-101937]
- [`104c360`](https://github.com/GTOsss/dev-brain/commit/104c3604839d3c5d6db6115de7e71c2d56dec3e3) — feat(packaging): windows-инсталлятор Dev Brain с публикацией на GitHub Releases [t-20270102-103147]

## [0.8.1] - 2027-01-02

- [`47e72c9`](https://github.com/GTOsss/dev-brain/commit/47e72c95078ab925a9056fc814ce12f7afd14321) — chore(release): подготовить релиз 0.8.0
- [`12344c8`](https://github.com/GTOsss/dev-brain/commit/12344c8e998c7ace8854de35818670bd66700ff1) — fix(db): добавить миграцию колонок sent_at и started_at session_runs

## [0.8.0] - 2027-01-02

- [`a261162`](https://github.com/GTOsss/dev-brain/commit/a261162a09c55eaa35ea4f072afecad66fa685a9) — chore(release): подготовить релиз 0.7.0
- [`d8250e0`](https://github.com/GTOsss/dev-brain/commit/d8250e0acf96d37be558798aac9827334cf3ad52) — feat(projects): добавить шаблон skill merge в системные файлы проекта
- [`d0200c6`](https://github.com/GTOsss/dev-brain/commit/d0200c68766550fd0b8e9a96bd8de07f82c78af4) — fix(git): commitMainView — подтверждение rollback по регламенту модальных окон [t-20270101-152708]
- [`519d30a`](https://github.com/GTOsss/dev-brain/commit/519d30a14ac084035d9cbd978e226f3e947008c6) — fix(ui): languageSettingsDialog — регламент модальных окон и замена window.confirm [t-20270101-152705]
- [`d75d74b`](https://github.com/GTOsss/dev-brain/commit/d75d74b431d06f145d14e9c0ca62b09d1b9cf467) — fix(ui): systemFilesDialog — привести к регламенту модальных окон [t-20270101-152704]
- [`54af22d`](https://github.com/GTOsss/dev-brain/commit/54af22db2311f00e252ad9490899c92bd2849486) — fix(ui): folderPickerDialog — привести к регламенту модальных окон [t-20270101-152703]
- [`5cb8a64`](https://github.com/GTOsss/dev-brain/commit/5cb8a64a499dcd889fa097eca6641b1be6654fe1) — fix(ui): runtimeConfirmDialog — привести к регламенту модальных окон [t-20270101-152702]
- [`22b39ba`](https://github.com/GTOsss/dev-brain/commit/22b39babe5d49b598df2291df0258f1d86c7263e) — chore(gitignore): добавить каталоги merge-batches и merge-conflicts в игнор
- [`4cbe4f5`](https://github.com/GTOsss/dev-brain/commit/4cbe4f5f2fc929e05e41337624dd550f195fded1) — chore(tasks): изменить статус задачи на draft
- [`3258492`](https://github.com/GTOsss/dev-brain/commit/3258492866c47bbafb6a01314c235ec262072368) — chore: рефакторинг спеки [t-20270101-180436]
- [`4e403a0`](https://github.com/GTOsss/dev-brain/commit/4e403a066ceb35796ab3eadfa41b0de48a44fc62) — fix(ui): aboutDialog — привести к регламенту модальных окон [t-20270101-152701]
- [`7973a26`](https://github.com/GTOsss/dev-brain/commit/7973a268221707bd09b17f7e0410ed3130f96540) — chore(task-manager): добавить черновик задачи об улучшении UI списка ai-сессий
- [`5da99fc`](https://github.com/GTOsss/dev-brain/commit/5da99fc64e81ef0dbd1b4886687a9bb9daa06a21) — docs(spec): разделить спеку «Список AI-сессий» (8-1) на несколько файлов [t-20270101-180436]
- [`9ae5479`](https://github.com/GTOsss/dev-brain/commit/9ae5479deae4466622447357e06d86ed9b5d0356) — feat(settings): вынести инструкции harness в пользовательский файл в .dev-brain проекта [t-20261231-141600]
- [`f281091`](https://github.com/GTOsss/dev-brain/commit/f2810911627017f93be0721a4e3d44699c1a2fe1) — chore: улучшить UI/UX в списке ai-сессий [t-20270101-185906]
- [`4d6eae9`](https://github.com/GTOsss/dev-brain/commit/4d6eae928d3ad0b3de520cafa1ea5817d191468e) — chore(task-manager): добавить задачу о фокусе в композере при создании worktree
- [`bcce37e`](https://github.com/GTOsss/dev-brain/commit/bcce37e6d1603aa414a6e86449ae1d1ddc3db982) — chore(task-manager): добавить задачу о хот-кее для мержа выполненной задачи
- [`6869ea3`](https://github.com/GTOsss/dev-brain/commit/6869ea360da769d0b7075f37d603b2bc6d28eb5a) — feat(sessions): улучшить UI/UX в списке ai-сессий [t-20270101-185906]
- [`9bcc08a`](https://github.com/GTOsss/dev-brain/commit/9bcc08a06ae561e907b2d408d2d19a1d216e0818) — chore: фокус при создании сессии в worktree [t-20270101-231450]
- [`4788a2a`](https://github.com/GTOsss/dev-brain/commit/4788a2ad160c90e50f35c16eac9926cb90418c54) — chore(task): добавить задачу об улучшении отображения harness сессии
- [`b621f70`](https://github.com/GTOsss/dev-brain/commit/b621f703d110e366e1fb7423f757e8eb5a9a5603) — docs(task-manager): добавить черновик задачи об улучшении UI/UX dev brain
- [`fadb201`](https://github.com/GTOsss/dev-brain/commit/fadb201ebe3414eeecbfdc5f232559a19dc802a0) — chore: хот-кей на мерж выполненой задачи [t-20270101-231747]
- [`ea5b2d3`](https://github.com/GTOsss/dev-brain/commit/ea5b2d360f6f955a0eee315ddd12e884ca3b7996) — fix(sessions): возврат фокуса в композер после создания worktree [t-20270101-231450]
- [`2e03c65`](https://github.com/GTOsss/dev-brain/commit/2e03c65697be1ef7d3f94385650e19e531e2d30e) — chore: улучшенный UI/UX dev brain [t-20270101-232421]
- [`ee9a208`](https://github.com/GTOsss/dev-brain/commit/ee9a20842acd49624f373adac9d3902006257fe5) — chore: улучшенное отображение harness сессии [t-20270101-232239]
- [`a2d6dd7`](https://github.com/GTOsss/dev-brain/commit/a2d6dd711cc6c48995cb07c185422e1de65de936) — feat(ui): визуальное приглушение неактивных областей по фокусу [t-20270101-232421]
- [`25b9ec1`](https://github.com/GTOsss/dev-brain/commit/25b9ec155c83d7651b07d7540cea31c30ccb32dd) — feat(settings): вынести инструкции harness в пользовательский файл в .dev-brain проекта [t-20261231-141600]
- [`5e70801`](https://github.com/GTOsss/dev-brain/commit/5e7080100ff8330729ba8ec691501fedcbe8412c) — feat(worktree): хоткей и Alt-подсказка для вмерживания отдельной ветки в AI-сессии [t-20270101-231747]
- [`74b3952`](https://github.com/GTOsss/dev-brain/commit/74b3952d4269236e54a205d6416e2f485a293f44) — chore: время выполнения задачи со всем каскадом действий [t-20261231-002305]
- [`3ea3169`](https://github.com/GTOsss/dev-brain/commit/3ea316998519e81f3939d76e24e12cee8889ce55) — feat(updater): внешняя доставка обновлений Dev Brain через release-манифест и безопасные миграции [t-20261230-224246-8]
- [`296f2be`](https://github.com/GTOsss/dev-brain/commit/296f2bed667bd9a48b686fcd859959e28ca57b24) — fix(worktree): исправить ложный NOT_FOUND merge-job при вмерживании worktree [t-20261231-024927]
- [`5323529`](https://github.com/GTOsss/dev-brain/commit/53235297eac5ed017ed1e5d89102b9104c54732f) — chore: авторизация в opencode-go [t-20261230-132414]
- [`45329b6`](https://github.com/GTOsss/dev-brain/commit/45329b6fbc58521bf9ca07b3d252bb8b7fe91753) — feat(sessions): сворачивать детали harness в единый аккордеон AI-сессии [t-20270101-232239]
- [`9371ad7`](https://github.com/GTOsss/dev-brain/commit/9371ad7273d52b76ceb97349b5d30266517dd1fa) — feat(settings): вынести инструкции harness в пользовательский файл в .dev-brain проекта [t-20261231-141600]
- [`b21629a`](https://github.com/GTOsss/dev-brain/commit/b21629a638612d10e5a117285d779ed472a254da) — fix(worktree): защитить merge-job от ложного NOT_FOUND при пропаже job-файла [t-20261231-024927]
- [`5bd8c7a`](https://github.com/GTOsss/dev-brain/commit/5bd8c7a7857ea67b32bb40818cd17d2e129cb46c) — feat(sessions): время выполнения задачи со всем каскадом действий [t-20261231-002305]
- [`2cfa787`](https://github.com/GTOsss/dev-brain/commit/2cfa78793ababe03c40259f93aa55f7cc603c515) — feat(updater): внешняя доставка обновлений Dev Brain через release-манифест и безопасные миграции [t-20261230-224246-8]
- [`ab30c49`](https://github.com/GTOsss/dev-brain/commit/ab30c49fbfe65898cfd2b329ae210e2ece2b774c) — docs(agents): добавить требование коммитить изменения после релиза
- [`b11498b`](https://github.com/GTOsss/dev-brain/commit/b11498b7de6d8ad4d892069ad783186fbdb556c1) — chore(task-manager): добавить черновики задач
- [`ffcaf4c`](https://github.com/GTOsss/dev-brain/commit/ffcaf4cbd69a0d0a1e74a8e698e4cffeeb7e4e3b) — chore(tasks): обновить задачу о списке коммитов и добавить задачу о компактном виде AI-сессий
- [`ce85c53`](https://github.com/GTOsss/dev-brain/commit/ce85c539e506911fde1faffc13ff472c13977ebc) — feat(harness): авторизация в opencode-go [t-20261230-132414]
- [`f09f77d`](https://github.com/GTOsss/dev-brain/commit/f09f77d48504b071c18f1bd617b923b007509d0e) — fix: исправить типы статуса git и аккордеона harness для сборки релиза

## [0.7.0] - 2027-01-01

- [`4303df5`](https://github.com/GTOsss/dev-brain/commit/4303df5aa0af39078f90917bfd543590f5ca7111) — fix(opencode): определить права агента dev-brain-ro
- [`47cf710`](https://github.com/GTOsss/dev-brain/commit/47cf710f793f8f715a2022f95c169db70393b443) — fix(ui): исправить типы RefObject и идентификатора вложения
- [`d029bce`](https://github.com/GTOsss/dev-brain/commit/d029bce2815dba8e93402a4c7a295c85e00160dc) — docs(task): добавить задачу на рефакторинг спеки
- [`8f8414a`](https://github.com/GTOsss/dev-brain/commit/8f8414ac76dfad74e1680660b9038462592e6f79) — chore(release): подготовить релиз 0.6.0
- [`1a8a26d`](https://github.com/GTOsss/dev-brain/commit/1a8a26d25aae3c86954bc60ab1bc36fc642df6de) — feat(worktree): пакетный мерж worktree-сессий одной командой и синхронизация статусов [t-20270101-172642]
- [`2f25cb0`](https://github.com/GTOsss/dev-brain/commit/2f25cb01244312aac0da1502271e7ad9d4ce2519) — fix(worktree): исправить типы при пакетном мерже

## [0.6.0] - 2027-01-01

- [`df82a4a`](https://github.com/GTOsss/dev-brain/commit/df82a4ad4194466912588f764ffdb8c987f07ea8) — chore(release): подготовить релиз 0.5.0
- [`a133499`](https://github.com/GTOsss/dev-brain/commit/a133499fc8a65a884f3585d8cda735470e9c9a5c) — docs(task): уточнить требования к счётчику AI-сессий и поведению spec-picker
- [`c3a097d`](https://github.com/GTOsss/dev-brain/commit/c3a097da07f65d8e4f64feb8b0a2cb947eb299dd) — chore(tasks): включить worktree для двух задач
- [`8cb898a`](https://github.com/GTOsss/dev-brain/commit/8cb898a8e545ec26af6cf14e4bce9684e99b7f47) — chore: улучшение UX/UX разедела списка-ai чатов [t-20270101-145746]
- [`af7c6cb`](https://github.com/GTOsss/dev-brain/commit/af7c6cb02e1277b745ff4bc88576d7d6ed0fef41) — docs(worktree): актуализировать спеку мержа worktree и CLI dev-brain
- [`a368ebf`](https://github.com/GTOsss/dev-brain/commit/a368ebf85836f645c2753166b17862da92dc1c16) — feat(sessions): улучшение UX в AI-сессиях [t-20270101-141553]
- [`f0313c4`](https://github.com/GTOsss/dev-brain/commit/f0313c44ed810d365bcca1738ab50ae9662bcb2c) — chore: режим RO [t-20261230-235432]
- [`ac38d32`](https://github.com/GTOsss/dev-brain/commit/ac38d327ccf8deb6c2ce8df31f628554b44ea758) — fix(ui): worktreeMergeModal — привести к регламенту модальных окон [t-20270101-152706]
- [`8147957`](https://github.com/GTOsss/dev-brain/commit/8147957702858c14c57d26064d47564b202365cf) — feat(sessions): всплывающее уведомление о завершении операции harness [t-20261231-002757]
- [`5ff9819`](https://github.com/GTOsss/dev-brain/commit/5ff98193a3d26d63c4b010555d100d51732a3bb3) — chore: открытые файлы спеки [t-20261230-173457]
- [`9f4f5a3`](https://github.com/GTOsss/dev-brain/commit/9f4f5a309373841a75ef786e988bb92fc4dca308) — chore: возможность вставки файлов [t-20261230-210517]
- [`e2d72cb`](https://github.com/GTOsss/dev-brain/commit/e2d72cbf4034f5173181abbb928849c22f777258) — chore: похоже по таймауту сбрасывается позиция скролла [t-20261231-010245]
- [`6d0d83c`](https://github.com/GTOsss/dev-brain/commit/6d0d83ceaca91767b1c7ad659b0ea7d9c621ec69) — feat(sessions): улучшение UX раздела списка AI-чатов [t-20270101-145746]
- [`689a368`](https://github.com/GTOsss/dev-brain/commit/689a368d414d843958c33cdd1eff7e2ac557c18a) — feat(settings): вынести инструкции harness в пользовательский файл в .dev-brain проекта [t-20261231-141600]
- [`a7d6b58`](https://github.com/GTOsss/dev-brain/commit/a7d6b5869b56854c8dace9b4a2ad0a0ef26a0330) — feat(tasks): создание сущностей через Alt+Insert в разделе «Задачи и спецификация» [t-20261230-195750]
- [`ae52511`](https://github.com/GTOsss/dev-brain/commit/ae5251156cbbb1f26d7d90c3f7964b6316e238a4) — fix(tasks): не сбрасывать позицию скролла дерева задач и спецификации при фоновом обновлении [t-20261231-010245]
- [`b0decea`](https://github.com/GTOsss/dev-brain/commit/b0deceaf0cf8cd3cd1a73a3ebb01dc0b530328ba) — feat(sessions): режим RO (только чтение) для AI-сессий [t-20261230-235432]
- [`97f094e`](https://github.com/GTOsss/dev-brain/commit/97f094eed5783081cf0c71cd7192b294f94ba750) — feat(spec): открытые файлы спецификации в разделе «Задачи и спецификация» [t-20261230-173457]
- [`4e56ba9`](https://github.com/GTOsss/dev-brain/commit/4e56ba9495b76ec69c85cf2bda438ebcacd8dc21) — fix(tasks): удаление задачи — заменить window.confirm модальным подтверждением [t-20270101-152710]
- [`2e0cd29`](https://github.com/GTOsss/dev-brain/commit/2e0cd2930760ba33a031cbb9f0632e5ef4af6d58) — feat(sessions): возможность вставки файлов [t-20261230-210517]
- [`704eda6`](https://github.com/GTOsss/dev-brain/commit/704eda6c1a8b2abf9c52a41c53fb2fc2a3186ccb) — fix(editor): закрытие изменённого файла — заменить window.confirm модальным подтверждением [t-20270101-152709]
- [`a40858c`](https://github.com/GTOsss/dev-brain/commit/a40858c1e9a53b946d6eb49af25e97d09af28e8e) — fix(worktree): worktreeConflictResolver — подтверждения по регламенту модальных окон [t-20270101-152707]
- [`3cf8246`](https://github.com/GTOsss/dev-brain/commit/3cf8246915124be854b23a8b3c71198288c1a936) — docs(task): добавить задачу на пакетный мерж worktree-сессий и синхронизацию статусов
- [`4eea2bc`](https://github.com/GTOsss/dev-brain/commit/4eea2bcf0505044eb32f501a7c7b164ecf35d6e3) — chore(dev-brain): создай задачу на улучшение окна просмотра релизов … [9a7f949a]
- [`9df9ce4`](https://github.com/GTOsss/dev-brain/commit/9df9ce4b8cb6f1e29718c27e8caa7db1d3d73e28) — feat(ui): окно About — markdown-просмотр релизов, фиксированный размер и сайдбар со списком релизов [t-20270101-203455]

## [0.5.0] - 2027-01-01

- [`053bb38`](https://github.com/GTOsss/dev-brain/commit/053bb3826d1176f423bfee3ac37092f3ef55f520) — chore(release): подготовить релиз 0.4.0
- [`f97b84b`](https://github.com/GTOsss/dev-brain/commit/f97b84b04e8f9df408f38fb06ec88a80ffb00fb8) — feat(worktree): снимок рабочей копии, diff ветки и модалка вмерживания с предпросмотром [t-20270101-124423]
- [`45f16af`](https://github.com/GTOsss/dev-brain/commit/45f16af0c63681e3600ba7f8fb298c08f9252144) — feat(tasks): показывать задачи, выполненные в worktree, во всех списках [t-20270101-134918-3]
- [`f8099b1`](https://github.com/GTOsss/dev-brain/commit/f8099b10989aef4e51b094f6d67ab57521e6ca73) — feat(worktree): хоткей Alt+W для переключения отдельной ветки [t-20270101-134918]
- [`b28d417`](https://github.com/GTOsss/dev-brain/commit/b28d41762eccf494487d32a3db1a2a1e3148ad20) — chore(tasks): добавить черновик задачи об улучшении UX AI-сессий
- [`c47b565`](https://github.com/GTOsss/dev-brain/commit/c47b56510abba234097ff74a50e67ecd3e2e94a4) — fix(sessions): разделение ошибок соединения и действий, состояние кнопки мержа и восстановление после сетевой ошибки [t-20261230-224246-6]
- [`b483a08`](https://github.com/GTOsss/dev-brain/commit/b483a0888e9977a06a20f7d9a5c2450bc7f4d5e6) — chore: удаление чата с worktree [t-20261231-060314]
- [`cc232e9`](https://github.com/GTOsss/dev-brain/commit/cc232e9089dd70e53629a181dcb8b122dd094906) — feat(worktree): удаление чата с worktree — подтверждение и очистка worktree и сессии harness [t-20261231-060314]
- [`4b18e9b`](https://github.com/GTOsss/dev-brain/commit/4b18e9b4f04efc27c60da05c02270e1cefda28f8) — feat(runtime): фоновая сборка релиза после squash-мержа worktree [t-20261230-224246-4]
- [`e583b81`](https://github.com/GTOsss/dev-brain/commit/e583b8112255703c663f940d6e899854d3be5ab0) — chore: улучшение UX в AI-сессиях [t-20270101-141553]
- [`2923b95`](https://github.com/GTOsss/dev-brain/commit/2923b95d18ee10d19d48d536dbf4f85b288dde5d) — chore(dev-brain): task t-20270101-134918-2 [a213b012]
- [`2646714`](https://github.com/GTOsss/dev-brain/commit/26467146c705fadb375015d3accd1a5e908e5095) — chore: создание сущностей через hotkey [t-20261230-195750]
- [`c3734f2`](https://github.com/GTOsss/dev-brain/commit/c3734f2b2bfc386c28ef9ca2b366faf6642882b2) — fix(sessions): разделение ошибок соединения и действий, состояние кнопки мержа и восстановление после сетевой ошибки [t-20261230-224246-6]
- [`9753fc4`](https://github.com/GTOsss/dev-brain/commit/9753fc427dc26557e2bf32454f7351052d94f865) — chore(task-manager): добавить задачу на 3-way merge-редактор конфликтов
- [`dd31108`](https://github.com/GTOsss/dev-brain/commit/dd311086fa6a661f9014bf5ffe363cb6377c5bea) — docs(release): закрепить правило вычитки релизных заметок и добавить задачу по UX AI-сессий
- [`12d6d10`](https://github.com/GTOsss/dev-brain/commit/12d6d105f92873969b14a69c3c6cba6f0029e97e) — chore(dev-brain): task t-20270101-175100 [b1a8dde2]
- [`91cdac8`](https://github.com/GTOsss/dev-brain/commit/91cdac8ab920d6b37044e02cf6db5908ae1f7aca) — chore(dev-brain): task t-20261231-052433 [838eec97]
- [`91162d1`](https://github.com/GTOsss/dev-brain/commit/91162d1484611530a26f11fe78621db0b8cf6136) — feat(task-manager): требовать worktree: true для задач агента

## [0.4.0] - 2027-01-01

- [`d16cd39`](https://github.com/GTOsss/dev-brain/commit/d16cd3903ea78af1d5ae48f69dd0fc05df8ed65d) — chore(release): подготовить релиз 0.3.2
- [`ec7d06b`](https://github.com/GTOsss/dev-brain/commit/ec7d06ba912aa9e671a7a17ba454809d1e99b9b1) — feat(sessions): статусы задач в SpecPicker [t-20270101-031207]
- [`a3d7ab0`](https://github.com/GTOsss/dev-brain/commit/a3d7ab0908f9cf5b91cde9c77d585b1f072a86c1) — feat(tasks): фильтры задач [t-20270101-112138]
- [`a29e171`](https://github.com/GTOsss/dev-brain/commit/a29e1714dc0f7ecdf1f39a5e22c2c78e35ac0fae) — chore(dev-brain): актуальность задачи t-20261231-051246 [0b8827c3]
- [`9ad8a36`](https://github.com/GTOsss/dev-brain/commit/9ad8a36ba316833c64c3e207423e974cfa35fe04) — chore: уточнить предупреждение о подготовке задач и добавить модель для сообщений коммита
- [`099f436`](https://github.com/GTOsss/dev-brain/commit/099f43674cbc21a2f9e1ef1d20f6040bc812188d) — chore(dev-brain): нужно создать задачи: - hotkey для быстрого включе… [9acfa354]

## [0.3.2] - 2027-01-01

- [`dea7be8`](https://github.com/GTOsss/dev-brain/commit/dea7be8f73921a1c7a53ad6eddfb957a010b927f) — chore(release): подготовить релиз 0.3.1
- [`59ab22b`](https://github.com/GTOsss/dev-brain/commit/59ab22ba31e6a196d6afa0cb45e6926ca559937f) — fix(opencode): считать таймаут completeText от общего дедлайна
  Запрос к generate/text больше не обрывается по окну прогрева модели (readyDeadline), а ждёт до timeoutMs; TimeoutError/AbortError преобразуются в понятное сообщение об ошибке. Актуализирована спека 8-3.
- [`4649dc6`](https://github.com/GTOsss/dev-brain/commit/4649dc6b1e1f1c7beae0c6f684e928fb65a0a327) — chore(task): уточнить задачу о снимке рабочей копии в worktree [t-20270101-124423]

## [0.3.1] - 2027-01-01

- [`a89bd38`](https://github.com/GTOsss/dev-brain/commit/a89bd385fcb9845faeebcf5043ad35d3cac9da73) — fix(worktree): доработать разрешение конфликтов и сохранение удалённого черновика
- [`f9333a5`](https://github.com/GTOsss/dev-brain/commit/f9333a545377f4ce8dda7d52ac1548f3972a760a) — chore(git): зафиксировать конфиг и заметку о таймауте генерации сообщения коммита [t-20270101-041102]
- [`eacb110`](https://github.com/GTOsss/dev-brain/commit/eacb1104e99de247694188ee80491271a62159c1) — chore(task): добавить черновик задачи о снимке рабочей копии в worktree [t-20270101-124423]
- [`39637c0`](https://github.com/GTOsss/dev-brain/commit/39637c05b9579eef1136e8dffa189600c225f847) — chore(release): подготовить релиз 0.3.0

## [0.3.0] - 2027-01-01

- [`15b2ce9`](https://github.com/GTOsss/dev-brain/commit/15b2ce998e03c7ccc0ff55b7c67f96a3a8b238ae) — chore: статусы задач в SpecPicker [t-20270101-031207]
- [`10ce74c`](https://github.com/GTOsss/dev-brain/commit/10ce74c7935006745204686e1b44cd61dbb33c27) — feat(git): окно истории Git (Alt+9) [t-20261230-130932]
- [`17958f0`](https://github.com/GTOsss/dev-brain/commit/17958f06deeefc6f7f7381173c1a7ebee9c97b36) — chore(release): подготовить релиз 0.2.0
- [`87933ed`](https://github.com/GTOsss/dev-brain/commit/87933edf557df47acdbe322c342d4f28772849db) — feat(git): генерация сообщения коммита через LLM по Ctrl+Alt+G [t-20270101-041102]
- [`7b872da`](https://github.com/GTOsss/dev-brain/commit/7b872da7dec6fd28a943067b43c671e3331d68d9) — chore(task): добавить задачу «Фильтры задач» [t-20270101-112138]
- [`9a10e95`](https://github.com/GTOsss/dev-brain/commit/9a10e95bd653f4f5be8a930b373f63caddfd53aa) — feat(worktree): пред-создание worktree задачи в композере и предупреждения до отправки [t-20270101-145200]
- [`8117273`](https://github.com/GTOsss/dev-brain/commit/8117273022364ea559a22749915b8084ca1ebd50) — chore: фильтры задач [t-20270101-112138]
- [`67a9ad0`](https://github.com/GTOsss/dev-brain/commit/67a9ad014aed465dd195854f9966cb5f263cb5cc) — feat(worktree): разрешение merge-конфликтов в трёхпанельном редакторе

## [0.2.0] - 2027-01-01

- [`e6a039c`](https://github.com/GTOsss/dev-brain/commit/e6a039c255cb471eedee70bc59c59267bfb31435) — chore(release): добавить changelog и release notes 0.1.0
- [`4996047`](https://github.com/GTOsss/dev-brain/commit/4996047311752d2e3547de305f4c5753b6e3fddf) — docs(spec): уточнить перезапуск runtime для изменений runtime.mjs
- [`5ca2061`](https://github.com/GTOsss/dev-brain/commit/5ca20614fd372540a6c21144f826cba9ec45d14d) — chore(opencode): подключить harness-instructions в конфиг
- [`390ed56`](https://github.com/GTOsss/dev-brain/commit/390ed56d7096137d782f6fba2c09d513fdd59b5b) — docs(spec): выделить страницы changelog и runtime, запретить дублирование
  Вынесены разделы о changelog и runtime в отдельные страницы спеки, устранены дубли между страницами, добавлено правило о ссылках вместо повторов. Добавлена задача t-20270101-031207.
- [`85e3538`](https://github.com/GTOsss/dev-brain/commit/85e35384694405453bd445a2f86f5525905386f0) — chore: статусы задач в SpecPicker [t-20270101-031207]
- [`4dac1b0`](https://github.com/GTOsss/dev-brain/commit/4dac1b03d9fc7d10754c44b3cec86f1e83008371) — feat(git): окно истории Git (Alt+9) [t-20261230-130932]

## [0.1.0] - 2027-01-01

- [`c45c4d3`](https://github.com/GTOsss/dev-brain/commit/c45c4d3927982955b114f86037f5c6e720a0bedc) — Initial commit
- [`d57308c`](https://github.com/GTOsss/dev-brain/commit/d57308c0d91be76aaa51ed8012d2d45558eeee87) — feat: дерево изменений в панели коммита и доработки чата
- [`775dc9c`](https://github.com/GTOsss/dev-brain/commit/775dc9c4f85ed076d1b9b51871a6f147c5d1373a) — feat: редактор Monaco, языковые паки и LSP-интеграция
- [`771dd21`](https://github.com/GTOsss/dev-brain/commit/771dd21730fb2113384767fa17143e685849700a) — feat: устойчивые прогоны сессий, таймауты и восстановление после перезапуска
- [`bb2c81b`](https://github.com/GTOsss/dev-brain/commit/bb2c81bdceb49edf74eef4492aec6146d3a83800) — feat: навигация с клавиатуры, черновики редактора и git-декорации
  - Проводник проекта: создание папок, переименование по F2, поиск и клавиатурная навигация (Alt+1/Esc/Enter)\n- Редактор: восстановление черновиков, подсветка git-изменений и контент файла из HEAD\n- Горячие клавиши для дерева файлов, списка чатов и панели коммита (Ctrl+K, Tab, Esc)\n- Обновлены AGENTS.md и todo.md
- [`24d32c9`](https://github.com/GTOsss/dev-brain/commit/24d32c9003759c9c916086f5a36edc2a51afa122) — feat: индексация изменений по Ctrl+Alt+A и доработки IDE
- [`4b7e1c9`](https://github.com/GTOsss/dev-brain/commit/4b7e1c902033650cabe9e5975b916131690e69ac) — feat: добавлен desktop-режим UI на Tauri
- [`c4048a0`](https://github.com/GTOsss/dev-brain/commit/c4048a01f8c2684c0d90ab102d27ffb3007f1ee4) — feat: встроенный выбор папки проекта в WebUI
  - Диалог обзора папок на сервере вместо системного выбора через PowerShell
  - Защита WebSocket-шлюза языков от ошибок сокета и падений при ECONNRESET
  - Добавлен Cargo.lock для desktop-сборки
- [`3d6d544`](https://github.com/GTOsss/dev-brain/commit/3d6d5449349aeff5a2aff9f11bde3e0109c4e930) — feat: удаление файлов в проводнике, unicode-подсветка и доработки редактора
  - добавлено удаление файлов и папок в проводнике с подтверждением и клавиатурной навигацией в контекстном меню
  - отключена подсветка неоднозначных unicode-символов в markdown и plaintext
  - исправлена обработка комментариев и строк в TextMate-теме
  - повышена устойчивость JSON Language Provider при освобождении ресурсов
  - добавлена команда commit в AGENTS.md и скилл commit
- [`7e214a0`](https://github.com/GTOsss/dev-brain/commit/7e214a0367b2a65bacc118ccd0a549c0d21bce17) — feat: статус untracked, черновики сессий и навигация PageUp/PageDown
  - выделен статус untracked для неотслеживаемых файлов Git
  - Ctrl+Alt+A для индексации работает на уровне окна
  - добавлены PageUp/PageDown в списках, поиск по папкам в проводнике
  - сохранение черновиков сообщений AI-сессий
  - исключение кэша harness из манифеста проекта
- [`71daaba`](https://github.com/GTOsss/dev-brain/commit/71daaba9b0d25d86eeb0684b9f5000e782800c96) — feat(sessions): интерактивные формы вопросов harness
- [`bffe542`](https://github.com/GTOsss/dev-brain/commit/bffe5420451a4645ed4886f03f72a212b23facad) — feat(sessions): сворачивание действий harness и markdown в рассуждениях
- [`9cf0b4b`](https://github.com/GTOsss/dev-brain/commit/9cf0b4bf90bb948dd0549360026af6ee3e9d8155) — feat(sessions): человекочитаемое отображение инструментов и raw-режим
  Добавлена настройка Raw JSON для показа исходного ввода инструментов. По умолчанию shell-команды показываются с оболочкой и командой, пути сокращаются относительно каталога проекта, метаданные выводятся полями.
- [`0470529`](https://github.com/GTOsss/dev-brain/commit/0470529c4741d5cafda497bbdaca10472ef63909) — fix(sessions): очистка NUL-символов перед сохранением и статус FAILED при ошибке harness
  Строки, действия и метаданные очищаются от \\u0000, который не принимает PostgreSQL. При ошибке сохранения результата harness прогон помечается как FAILED.
- [`ca63ec9`](https://github.com/GTOsss/dev-brain/commit/ca63ec9ac48380147189a3b8c59b8f7d90d43723) — feat(workspace): добавить переключатели ширины, высоты блоков и раскрытия вызовов
- [`e1e28ba`](https://github.com/GTOsss/dev-brain/commit/e1e28ba1f7b41c25633b40438a1a3e0cf46cb9ff) — feat(sessions): комментарии ИИ к действиям harness
- [`f5d4ec0`](https://github.com/GTOsss/dev-brain/commit/f5d4ec0cb1f7de718488265a74e78d00ab575415) — feat(sessions): добавить безопасный режим с подтверждением действий harness
- [`9725f2b`](https://github.com/GTOsss/dev-brain/commit/9725f2b8c22896551372d7cd2e7f3ace0b77208f) — feat: оценка риска действий harness, Alt-связки и Markdown-превью
  - LLM-оценка опасности, эффекта и чувствительности действий в панели подтверждения
  - синхронизация активного credential OpenCode и сброс кэша при ошибках авторизации
  - Alt-связки кнопок панели AI-сессии с подсказками при удержании Alt
  - режимы исходник/разделённый/превью для Markdown-файлов в редакторе
  - живая спецификация в spec/ и обновление AGENTS.md и todo
- [`c4009a5`](https://github.com/GTOsss/dev-brain/commit/c4009a5966a956fe3c21d59972cd79e6dfe6e0ee) — feat(sessions): восстановление потерянных ответов harness, постоянные данные OpenCode и обзорщик спецификации
- [`8196592`](https://github.com/GTOsss/dev-brain/commit/8196592db0e05b30e595f000e41b53689a2e7615) — refactor(spec): перенести спецификацию в .spec и обновить обзорщик
  - спецификация и ссылки перенесены из spec/ в системную директорию .spec/
  - обзорщик читает .spec, вставляет /.spec/... и поддерживает ширину панели и хоткеи
  - добавлены Shift+Tab/прокрутка превью и ignore для .spec в индексе и LSP-watcher
  - обновлены скилл spec и AGENTS.md
- [`1649500`](https://github.com/GTOsss/dev-brain/commit/1649500ccdce02315a8a0ef99c4f7cc701ad4dea) — feat(spec): вставлять путь раздела по Enter и вынести хоткеи дерева в shortcuts
  - Enter/Space на разделе спецификации подставляет путь каталога в композер, раскрытие — ←/→
  - getTreeFoldAllShortcut: Ctrl+Num± и Ctrl+=/- для раскрытия/сворачивания всех разделов
  - добавлен раздел спецификации 9-хоткеи и актуализированы связанные файлы
- [`b811af3`](https://github.com/GTOsss/dev-brain/commit/b811af368c8698dc6eaf7100191d0a2031fd86a7) — feat(sessions): добавить остановку генерации, индикатор контекста и live-статусы занятости чатов
  - кнопка Stop и прерывание текущего шага OpenCode
  - бейдж заполненности контекстного окна сессии
  - синхронизация статусов занятости всех AI-сессий по сокету
  - горячие клавиши Alt+стрелки и Ctrl+F4 для вкладок редактора
- [`44ff2b3`](https://github.com/GTOsss/dev-brain/commit/44ff2b385d672051c4f57fc8a20778e5e9854e64) — feat(sessions): инлайн-чипы спецификации в композере и спецификация
- [`b8303be`](https://github.com/GTOsss/dev-brain/commit/b8303be70bfe83007352f6e4a92b3413433fdb51) — feat(tasks): добавить раздел задач, сайдбар спецификации и доработки сессий
  - серверный модуль задач (локальный провайдер, фронтматтер, CRUD)
  - веб-модуль задач: панель, карточки, метаданные и основной вид
  - модуль спецификации: сайдбар, основной вид, ссылки между разделами
  - улучшения редактора, сессий и название сессии OpenCode
  - актуализирована спецификация в .spec
- [`fb406cc`](https://github.com/GTOsss/dev-brain/commit/fb406cc2b9e2fecfba87ea1785911e80f758e3f4) — feat(tasks): объединить задачи и спецификацию в раздел Alt+3
  - убрать отдельный раздел Alt+4 и SpecSidebar, объединить дерево .spec/ и задачи в TasksPanel (режимы Всё/Задачи)

  - добавить редактирование исходника спецификации (SpecSourceEditor) и сохранение документов

  - поддержать чипы и заголовки сессий для ссылок на задачи .task-manager

  - доработать SpecPicker, композер и рабочую область под объединённый раздел

  - актуализировать спецификацию и задачи
- [`fe9c2a8`](https://github.com/GTOsss/dev-brain/commit/fe9c2a87e64e0e92a68b56119bfc9a6dbc46a191) — docs(spec): разделить спеку AI-сессий на список и взаимодействие с harness
- [`7754de7`](https://github.com/GTOsss/dev-brain/commit/7754de7fc1c421c0880dfea689c95de01aed8bca) — feat(tasks): переход в редактор по Enter и возврат фокуса по Esc в дереве задач
  Enter открывает задачу или спеку для редактирования с фокусом в редакторе, Esc возвращает фокус в активную область редактирования. Состояние курсора дерева сохраняется при потере фокуса. Обновлены спека, скилл task и задачи.
- [`9d81182`](https://github.com/GTOsss/dev-brain/commit/9d81182d8fbae887e159a291884840a4d9ce86eb) — fix(tasks): сделать выбор задачи и спецификации взаимоисключающим
- [`5cdd32b`](https://github.com/GTOsss/dev-brain/commit/5cdd32b7e2919585f15b1bd20027a9973b5b801c) — feat(projects): создавать системный набор файлов при открытии проекта
- [`2c70807`](https://github.com/GTOsss/dev-brain/commit/2c708078a782d08540abea707878dd580ad836b4) — docs(spec): актуализировать раздел задач и спецификации
- [`9db95da`](https://github.com/GTOsss/dev-brain/commit/9db95da510b9209831d253f8cc2e37eba8c85057) — feat(tasks): добавить автодополнение спецификаций в поле spec задач
- [`9e90fa8`](https://github.com/GTOsss/dev-brain/commit/9e90fa8493b87abdac742aeb87504a4910996432) — feat(tasks): сгруппировать задачи под спеками в обзорщике и вынести общее дерево
- [`3e57e07`](https://github.com/GTOsss/dev-brain/commit/3e57e0780923e275854430973d00f43d6334e215) — feat: переименовать AI IDE в Dev Brain и доработать AI-сессии
  - переименовать пакеты, настройки, протокол и темы в Dev Brain
  - добавить происхождение сессий, конфиг заголовков, чипы и preview в списке AI-сессий
  - добавить мультикурсор WebStorm и актуализировать спецификации и задачи
- [`bb8d2cc`](https://github.com/GTOsss/dev-brain/commit/bb8d2cc7dad5482fcc5e2baa1749fe3e70d2d63d) — feat(tasks): объединить режимы «Всё / Спека / Задачи» и добавить поиск по спецификации
- [`ddbdec7`](https://github.com/GTOsss/dev-brain/commit/ddbdec73acf4a76263728458cc59d5d24f17630e) — feat(sessions): выделить окончательный ответ LLM и показывать изменённые файлы перед ним
  - подсветка финального ответа в ленте сообщений
  - блок изменённых файлов перед окончательным ответом
  - актуализирована спека harness и задачи
- [`dce852d`](https://github.com/GTOsss/dev-brain/commit/dce852d36037150a737078b04cd40afb6afe98a7) — feat(settings): хранить настройки проекта в .dev-brain/settings.json
- [`7a34714`](https://github.com/GTOsss/dev-brain/commit/7a34714724aa992d9bcd64b5e0f4cf2d3ad9e426) — feat(sessions): добавить git-worktree для задач и сессий
- [`304b69c`](https://github.com/GTOsss/dev-brain/commit/304b69ca2ad648c891c919c42ff1c3e4f5ed31f8) — chore(tasks): обновить задачи и команды в AGENTS.md
- [`43d7891`](https://github.com/GTOsss/dev-brain/commit/43d78916fe9c472ad25b3d599b4884c996181f5d) — docs(spec): вынести worktree в отдельную спеку 8-7 и обновить задачи
- [`b88789c`](https://github.com/GTOsss/dev-brain/commit/b88789c305abed4640ea1124ae235b6fda9c4433) — chore(git): игнорировать каталог data/worktrees
- [`836041f`](https://github.com/GTOsss/dev-brain/commit/836041f9441db2e0d296607f6388e3bfd6d775dc) — feat(git): показывать git-статусы в деревьях спецификации и задач
- [`a72d1aa`](https://github.com/GTOsss/dev-brain/commit/a72d1aa492518776d699e4b3afc9d0fccc85a168) — feat(git): squash-мерж worktree и сверка статусов сессий
- [`eeaf75d`](https://github.com/GTOsss/dev-brain/commit/eeaf75d99ab762db5a7bb9c31e87ace3f4eaacb0) — feat(git): уточнить squash-мерж в UI и подсказках
- [`a6bfd16`](https://github.com/GTOsss/dev-brain/commit/a6bfd16faf994ab9766c9b2c7fef5e8a29ec8a1c) — feat(sessions): включить отдельную ветку вручную из композера
- [`bb63b07`](https://github.com/GTOsss/dev-brain/commit/bb63b07c0825aaacb2d5f9dd9d0a9c94823ab9e5) — feat(worktree): настраиваемый коммит мержа и ветка по задаче
- [`c54aace`](https://github.com/GTOsss/dev-brain/commit/c54aacee6559a93aa1f30ab306adaf666faabcb7) — chore(tasks): добавить задачи и флаг worktree
- [`12ec5ef`](https://github.com/GTOsss/dev-brain/commit/12ec5ef1e6dd8ee87e6342f85dd1f6847de99d84) — docs(spec): добавить спеку подсказок хоткеев в интерфейсе
  Добавлен раздел 9-2 «Подсказки хоткеев»: Alt-удержание, hover-title, постоянные подсказки. Обновлены ссылки в связанных спеках, задача t-20261230-183001 перенесена в done.
- [`3de849c`](https://github.com/GTOsss/dev-brain/commit/3de849cba91ddfe468c09c2c62ee6e422e65565f) — fix(worktree): дозаполнять заголовок ручного worktree после первого сообщения
- [`8f499ef`](https://github.com/GTOsss/dev-brain/commit/8f499ef9c129a1fa4882221a99fbebec89f7d40a) — feat(tasks): настройки задач по умолчанию (шаблон при создании) [t-20261230-200416]
- [`e2a44f0`](https://github.com/GTOsss/dev-brain/commit/e2a44f02793f89c80685f68013d19f9d591e9433) — feat(worktree): трансформации подстановок в шаблоне коммита мержа
  Дефолтный шаблон использует lowerFirst для заголовка задачи; поддержаны трансформации |lowerFirst, |lower, |upper. Актуализирована спека и задачи.
- [`f4227ce`](https://github.com/GTOsss/dev-brain/commit/f4227cec43cc89c395fc9ba3ee2f78b3a8688ed6) — fix(worktree): openCode-воркер запускается в cwd основной папки вместо worktree сессии [t-20261230-212905]
- [`7ad067a`](https://github.com/GTOsss/dev-brain/commit/7ad067a937e1debe03e2c5c6e1e4aeb6b86eab1f) — feat(worktree): сохранение изменений пользователя при принятии изменений из worktree [t-20261230-210653]
- [`ec738d2`](https://github.com/GTOsss/dev-brain/commit/ec738d2a56e0a91e3ceabf978cfd315b3f23c977) — docs(tasks): детализировать задачи sync scroll и подсветки задач в дереве
- [`3e6297a`](https://github.com/GTOsss/dev-brain/commit/3e6297a04bdfbb1a84edcaa7d7d0ca655e8d118c) — feat(build): запуск desktop-приложения из собранных файлов
  - scripts/start.mjs: поднимает собранный API (DEV_BRAIN_STATIC_WEB=0) и запускает Tauri exe
  - npm-скрипты build/start/start:web и пустой beforeBuildCommand в Tauri
  - актуализирована спецификация и README, добавлены задачи t-20261230-224246*
  - мелкие правки типов и диагностик в редакторе
- [`bb63e1e`](https://github.com/GTOsss/dev-brain/commit/bb63e1ef0a9a2420cd9d5b54af2aa03d28ecda0a) — feat(editor): sync scroll в md preview [t-20261230-163347]
- [`aaedfc8`](https://github.com/GTOsss/dev-brain/commit/aaedfc8ca75df7eb7fedcc67f7cbe60d6892273a) — docs(spec): актуализировать архитектуру проекта и задачу hot-update
- [`36af572`](https://github.com/GTOsss/dev-brain/commit/36af572f3847c0e8e694f0d27a6d7bc0ba30df8a) — fix(editor): исправить тип scrollContainerRef в MarkdownPreview
- [`63ddd56`](https://github.com/GTOsss/dev-brain/commit/63ddd5625d7578e376167f4b3a1dd31043a595f2) — docs(tasks): добавить задачу про иконку worktree в SpecPicker
- [`b0df4a1`](https://github.com/GTOsss/dev-brain/commit/b0df4a12ac8f4f56300b5998d53b5a92454e1701) — feat(runtime): добавить runtime-супервизор с apply и rollback
- [`af5afec`](https://github.com/GTOsss/dev-brain/commit/af5afec5cfa50a72d173a4090c0bfc6438d48ace) — feat(runtime): добавить версионируемые релизные сборки [t-20261230-224246]
- [`41948df`](https://github.com/GTOsss/dev-brain/commit/41948dfd938976537a516685dcbf67cc66089276) — docs(tasks): добавить задачи про режим RO и перенос счетчика токенов
- [`da995eb`](https://github.com/GTOsss/dev-brain/commit/da995eb5728157b585845914778b3f08f87af80d) — feat(desktop): запустить Tauri в runtime-режиме
- [`4f7b6e1`](https://github.com/GTOsss/dev-brain/commit/4f7b6e1c221b17546c5615bc3fde677ed54bbba5) — docs(tasks): обновить задачу про иконку ветки и добавить задачи о таймере и glob
- [`d49954e`](https://github.com/GTOsss/dev-brain/commit/d49954e578a5318419ac65bb763e3b35ce1dc92a) — docs(tasks): добавить задачу об уведомлении о завершении операции
- [`1a7fe53`](https://github.com/GTOsss/dev-brain/commit/1a7fe53aa1f887633827293f9a90ca3842efddf2) — docs(tasks): убрать выполненную задачу про SpecPicker и worktree
- [`4f21654`](https://github.com/GTOsss/dev-brain/commit/4f216545420d115e1e1c05fc8b7df7c373a59e8a) — feat(sessions): иконка ветки и приоритет в SpecPicker, блокировка отправки при включении worktree [t-20261230-231245]
- [`7902dde`](https://github.com/GTOsss/dev-brain/commit/7902dde4acd8df8fbe0aa80932a1b5149b422773) — docs(spec): актуализировать иконку ветки в компактном дереве задач
- [`88cdbeb`](https://github.com/GTOsss/dev-brain/commit/88cdbeb46602da402d4898581ad42329011fe5f0) — feat(worktree): добавить detached-мерж с журналом и восстановлением
- [`cf22375`](https://github.com/GTOsss/dev-brain/commit/cf2237520873ce836aa4bd4e336f88c7716bb1b8) — docs(tasks): добавить задачу об отмене зачёркивания выполненных задач
- [`e3376db`](https://github.com/GTOsss/dev-brain/commit/e3376dbf67d2efdf00230941b39699bcc6bad179) — feat(worktree): объединить бейджи отдельной ветки в тулбаре в одну иконку с тултипом
- [`56405a5`](https://github.com/GTOsss/dev-brain/commit/56405a5269c5546d8483ed4e72b2a355c8c26913) — docs(tasks): причесать задачи по skill task и добавить новые
- [`3cb3494`](https://github.com/GTOsss/dev-brain/commit/3cb34948198bea486e8139df70a0d56b2b9d72f7) — feat(tasks): подсветка выбранной задачи в обозревателе и дереве спек [t-20261230-174931]
- [`9edca75`](https://github.com/GTOsss/dev-brain/commit/9edca75f26b070c7ac3294df7a67fd5565993a56) — feat(runtime): кнопка «Обновить версию» и сценарий применения релиза в UI [t-20261230-224246-3]
- [`b5ffd11`](https://github.com/GTOsss/dev-brain/commit/b5ffd11029bb60c0b20df406febb16d9e77e8bf2) — feat(sessions): переместить счетчик токенов [t-20261231-000008]
- [`0b923f4`](https://github.com/GTOsss/dev-brain/commit/0b923f4d47bb31f813d730248e105ace34940743) — feat(tasks): статусы задач [t-20261230-210837]
- [`0dbbf4d`](https://github.com/GTOsss/dev-brain/commit/0dbbf4d3a340f17f7cb54e312d601d7eecfe6601) — feat(tasks): подготовительный режим черновиков и плоская структура задач
- [`b747a0f`](https://github.com/GTOsss/dev-brain/commit/b747a0f39ce1f17cad0c5d4cc097d9f289a7911b) — feat(runtime): кнопка «Обновить версию» и сценарий применения релиза в UI [t-20261230-224246-3]
- [`c2df24f`](https://github.com/GTOsss/dev-brain/commit/c2df24febf1ab00d05bc8f8f229744c40bc96e53) — chore(tasks): задача по ошибке merge-job и игнор data/merge-jobs/
- [`c8a7dc1`](https://github.com/GTOsss/dev-brain/commit/c8a7dc195cb46f24a9f95475070362fe236799bf) — fix(sessions): разделение ошибок соединения и действий, состояние кнопки мержа и восстановление после сетевой ошибки [t-20261230-224246-6]
- [`f552a0a`](https://github.com/GTOsss/dev-brain/commit/f552a0a35fbe1da855fe0bc89c8388fbb4ee412d) — chore: исправить логику поиска [t-20261230-173111]
- [`cfdad71`](https://github.com/GTOsss/dev-brain/commit/cfdad7192551366bba281664155b8b91e82fb5e0) — chore: связь выполняемой задачи в harness с задачами в проекте [t-20261231-005053]
- [`1f79ea1`](https://github.com/GTOsss/dev-brain/commit/1f79ea1fc626cd9f297df14fd5bdac97dc1586d3) — feat(runtime): кнопка «Обновить версию» и сценарий применения релиза в UI [t-20261230-224246-3]
- [`741484a`](https://github.com/GTOsss/dev-brain/commit/741484a09d715e40af7dbf38d899aff81c03b83b) — chore: непрочтенные сессии [t-20261230-201543]
- [`546cc59`](https://github.com/GTOsss/dev-brain/commit/546cc59c736e3e76b08ada4d308848d8eddeca8d) — chore: не нужно перечеркивать выполненные задачи [t-20261231-005707]
- [`d2e309b`](https://github.com/GTOsss/dev-brain/commit/d2e309b2792b2c81588ff6ba08536efe9574093f) — chore: уведомление о завершении [t-20261231-002757]
- [`2959692`](https://github.com/GTOsss/dev-brain/commit/2959692939e890591db643a2d30e49afea82499f) — chore: исследовать причину ошибки [t-20261231-024927]
- [`7c26868`](https://github.com/GTOsss/dev-brain/commit/7c26868666bad455777f33bf79d078a1119e7ab6) — chore: навигация по шагам harness через клавиатуру [t-20261230-175131]
- [`86df736`](https://github.com/GTOsss/dev-brain/commit/86df73637837a72f1eca3f281b60e61e84389e0b) — feat(sessions): непрочитанные AI-сессии [t-20261230-201543]
- [`5ee180e`](https://github.com/GTOsss/dev-brain/commit/5ee180ece5012c033176bfeb7b76fdc80ddc538f) — feat(sessions): навигация по шагам harness через клавиатуру [t-20261230-175131]
- [`a72603d`](https://github.com/GTOsss/dev-brain/commit/a72603d988d3c91d6a52066da0d14ff28eec899e) — fix(sessions): исправить тип выбранного шага в навигации harness
- [`ab98e06`](https://github.com/GTOsss/dev-brain/commit/ab98e063b24eec651ec2ece63725a8b4fdea6a1e) — chore: не дублировать "новую сессию" [t-20261231-004736]
- [`dfa661d`](https://github.com/GTOsss/dev-brain/commit/dfa661da5d867ace4df6d95632e116e0c800d115) — docs(agents): описать команду release
- [`350c934`](https://github.com/GTOsss/dev-brain/commit/350c934d0a1f4c73375208d174806b9b4e0f2be9) — feat(ui): кнопка Help с меню About — сведения о релизе, обновления и changelog [t-20261231-010352]
- [`898f12c`](https://github.com/GTOsss/dev-brain/commit/898f12c33ce0e48e02201058b30dc426eaed53b8) — chore(dev-brain): создай задачу для этого кейса, когда UI говорит: З… [705e1561]
- [`235cb1b`](https://github.com/GTOsss/dev-brain/commit/235cb1b6add31565e0e17b3d867f29c7be17fb27) — fix(tasks): перепрыгивать по совпадениям поиска без фильтрации дерева [t-20261230-173111]
- [`d1442fd`](https://github.com/GTOsss/dev-brain/commit/d1442fd7503577d42f1377d9b67eff02259983f0) — feat(tasks): связь выполняемой задачи в harness с задачами в проекте [t-20261231-005053]
- [`d1b9bb9`](https://github.com/GTOsss/dev-brain/commit/d1b9bb9f17ef392e1407d9c3afc455fa7cd95312) — chore: уточнить описание задачи и перевести в ready [t-20261231-065044]
- [`fee3f51`](https://github.com/GTOsss/dev-brain/commit/fee3f51647d3242007985146d828c85ac2c46d1d) — feat(ui): кнопка Help с меню About — сведения о релизе, обновления и changelog [t-20261231-010352]
- [`aadfcf0`](https://github.com/GTOsss/dev-brain/commit/aadfcf0590c39e0ea28314e429caf9c3ca06eb4e) — chore: реализовать окно просмотра истории git (по аналогии с webstorm, alt + 9) [t-20261230-130932]
- [`5e0d724`](https://github.com/GTOsss/dev-brain/commit/5e0d72431bfd9d85e6b986340caad0e684cdfdc7) — chore(tasks): уточнить задачу о подготовительном режиме для done-задач [t-20261231-065044]
- [`00b5864`](https://github.com/GTOsss/dev-brain/commit/00b5864a937c16ceac77f1ce61bfad2a56c752de) — fix(sessions): сессия по done-задаче переводится в «Подготовку к работе» [t-20261231-065044]
- [`b2e04f9`](https://github.com/GTOsss/dev-brain/commit/b2e04f98c8e896c7807db0c0da8035b6a1fd4f95) — chore(tasks): добавить задачу о приглушении прочитанных AI-сессий [t-20261231-043931]
- [`725b9c1`](https://github.com/GTOsss/dev-brain/commit/725b9c1b69b4068bfe2aa5110f258b5021fd0c00) — fix(sessions): приглушать прочитанные AI-сессии прозрачностью содержимого
- [`7458feb`](https://github.com/GTOsss/dev-brain/commit/7458febb4540db3cf28703cff7521a3c56eb0cff) — chore(tasks): добавить задачу о дублировании ссылки на задачу в списке AI-сессий [t-20261231-050925]
- [`d4514be`](https://github.com/GTOsss/dev-brain/commit/d4514bea9b263c8a5cf09f434d03fea375bf0e7d) — chore(tasks): добавить задачи об условиях тускнеющих чатов и детализации предупреждения подготовки
- [`e6f3436`](https://github.com/GTOsss/dev-brain/commit/e6f34368435cd052606435568a02480b1946444a) — fix(tasks): не нужно перечеркивать выполненные задачи [t-20261231-005707]
- [`a25b6ea`](https://github.com/GTOsss/dev-brain/commit/a25b6eafc0c4d5bc7158f4bb97cb8f11e96e0372) — chore(tasks): детализировать задачу о дублировании ссылки на задачу в списке AI-сессий [t-20261231-050925]
- [`db3cd15`](https://github.com/GTOsss/dev-brain/commit/db3cd150e3a8bbd5510bc2ecab05d1c97ec3c7b3) — docs(tasks): уточнить поведение ссылки на задачу и повысить приоритет задачи
- [`d9c796c`](https://github.com/GTOsss/dev-brain/commit/d9c796c77d3840db589faca6241f286aaf71aa94) — fix(sessions): в списке AI сессий не должна дублироваться ссылка к задаче [t-20261231-050925]
- [`5d09b73`](https://github.com/GTOsss/dev-brain/commit/5d09b7303366fbe71ac7b7caf5361145bb775603) — chore(tasks): добавить задачу о баге с окном обновления
- [`d8f076b`](https://github.com/GTOsss/dev-brain/commit/d8f076b32139e5482482529a5ca8f4ba3cb74853) — chore: баг с окном обновления (about) [t-20261231-054439]
- [`c842148`](https://github.com/GTOsss/dev-brain/commit/c842148c36c890ee9c2b361c0e29fa185f8f8b19) — fix(runtime): окно About предлагает более старый релиз как обновление (даунгрейд) [t-20261231-054439]
- [`e3842bd`](https://github.com/GTOsss/dev-brain/commit/e3842bdb11b41853690a49b008859afaab99842a) — fix(sessions): не дублировать "новую сессию" [t-20261231-004736]
- [`802cf75`](https://github.com/GTOsss/dev-brain/commit/802cf75ae786825c83257782b22254389ce61e10) — chore: исправить условия тускнеющих чатов [t-20261231-051246]
- [`5bc2cb1`](https://github.com/GTOsss/dev-brain/commit/5bc2cb1971b2589ae3aaf55179e4a6fbce6cfe56) — fix(sessions): добавлять harness инструкцию про скрытые каталоги для glob [t-20261231-001943]
  - общий файл инструкций harness подключается через instructions в opencode.json
  - правило hidden: true + path для .spec/.task-manager/.opencode
  - правило добавлено в шаблон AGENTS.md
  - тест harness-instructions.test.ts и актуализация спеки 8-6 и 6
- [`61b7b27`](https://github.com/GTOsss/dev-brain/commit/61b7b27604a034e2d19fa72c2b202030a987c3f7) — chore(tasks): добавить задачи о хранении инструкций harness и удалении чата с worktree
- [`d1967ae`](https://github.com/GTOsss/dev-brain/commit/d1967aefebc119cac0f343d5490599c381caae60) — chore(tasks): создавать задачи сразу причёсанными в статусе ready
  Обновлены skill task и его шаблон в server: агент сразу сверяется со спекой и кодом, выполняет явно запрошенные действия с задачами и создаёт новые задачи в статусе ready. Актуализированы спеки и добавлена задача t-20270101-051547 на semver/changelog/историю релизов.
- [`9000428`](https://github.com/GTOsss/dev-brain/commit/900042818aa5784eece9873ecfd059262c058b2a) — feat(release): semver-версии, changelog и история релизов в About
