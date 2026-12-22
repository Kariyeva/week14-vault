# Liquidity Vault — Solana DeFi Platform

Учебный проект AlmaU для **Solana Devnet**. Чтобы участвовать в общем пуле ликвидности, вкладчику пришлось бы самостоятельно рассчитывать долю и следить за действиями управляющего. Vault ведёт учёт в программе Solana. Вкладчик подписывает депозит или вывод в Phantom, видит расчёт до подписи и проверяет результат в Explorer. Стратегией управляет администратор.

[Программа Devnet](https://explorer.solana.com/address/Cbr13rbxieZvvV29kiZVwWSSWS4QuHhFrnuuuRJiZ2kq?cluster=devnet) · Program ID `Cbr13rbxieZvvV29kiZVwWSSWS4QuHhFrnuuuRJiZ2kq`

![Обзор Vault с данными Devnet](app/screenshots/dashboard.png)

[Страница администратора](app/screenshots/admin.png) · [Мобильный экран](app/screenshots/mobile.png) · Архив исходного интерфейса [после депозита](screenshots/week14-deposit.png) и [после вывода](screenshots/week14-withdraw.png).

## Команда и вклад

| Участница | Вклад и зона ответственности |
|---|---|
| Кариева Карина | Исходный Liquidity Vault, контракт и недели 8–10, первоначальная реализация последующих этапов, включая исходный веб-клиент Phantom, расчёты и формы |
| Смайылова Жасмин | Недели 11–12 — AMM, Raydium, котировки и обмен в обоих направлениях, тесты Swap |
| Асия | Неделя 13 — панель CLMM, диапазоны и тики, скрипты управления позицией и сбора комиссий, тесты |
| Абдрайм Еркежан | Неделя 14 — адаптивный интерфейс, Dashboard, состояния операций, история Devnet, страница администратора и интерфейс модулей, тесты отображения, документация |

## Все недели проекта

Недели 4–7 — подготовительные работы по Solana. На неделях 8–14 проект Liquidity Vault развивался от каркаса смарт-контракта до веб-приложения. Неделя 15 объединяет результаты для Demo Day.

| Неделя | Что сделано | Материалы |
|---|---|---|
| 4 | Первая программа в Solana Devnet | [Hello Solana](https://github.com/Kariyeva/week4-hello-solana) |
| 5 | Счётчик на Anchor | [Anchor Counter](https://github.com/Kariyeva/week5-anchor-counter) |
| 6 | Профиль пользователя на PDA | [PDA Profile](https://github.com/Kariyeva/week6-pda-profile) |
| 7 | Выпуск и переводы токена Token-2022 | [Token-2022](https://github.com/Kariyeva/week7-token2022) |
| 8 | Каркас Liquidity Vault | [Vault](https://github.com/Kariyeva/week8-vault) |
| 9 | Депозит и начисление долей | [Депозит и shares](https://github.com/Kariyeva/week9-vault) |
| 10 | Вывод токенов через CPI | [CPI и вывод](https://github.com/Kariyeva/week10-vault) |
| 11 | Тестовые токены и собственный пул Raydium CLMM | [Raydium CLMM](https://github.com/Kariyeva/week11-raydium) |
| 12 | Обмен через Raydium с защитой от проскальзывания | [Swap](https://github.com/Kariyeva/week12-vault) |
| 13 | Управление позицией, сбор комиссий и ребалансировка | [Транзакции и результаты](README.week13.md) · [Репозиторий](https://github.com/Kariyeva/week13-vault) |
| 14 | Веб-интерфейс с Phantom, депозит и вывод | [Код приложения](app/) · [Скриншоты](app/screenshots/) |
| 15 | Итоговый проект для Solana Demo Day | [Запуск и демонстрация](#демо-в-devnet) |

## Архитектура

- В `app/` Vite загружает JavaScript и CSS. `ui.js` связывает Phantom, формы и обновления, `layout.js` задаёт разметку, `dashboard.js` рассчитывает показатели, `admin.js` проверяет роль и подключает модули.
- `client.js` использует Anchor 0.31.1, частичный IDL, Solana web3.js и SPL Token. Перед чтением проверяет genesis hash Devnet. Подпись остаётся в Phantom.
- В `programs/simple_vault/src/` Rust и Anchor реализуют инструкции Vault, Swap и CLMM. В `scripts/` находятся сценарии Raydium, в `tests/` — тесты программы, в `receipts/` — предыдущие результаты.

### Аккаунты демо-Vault

Базовый [mint](https://explorer.solana.com/address/HrABhekXByAgF4hzAtqyEuR2M3a7aZJ3EHuZ9ZeMD28F?cluster=devnet) задан в `app/src/config.json`. Адреса PDA выводятся из Program ID и указанных ниже seeds.

| Аккаунт | Seeds | Кто управляет и что хранится |
|---|---|---|
| [VaultState](https://explorer.solana.com/address/C8BDxmPit2BvxedD5uQXmRtDkmfb8kaV6intLP7H6XYM?cluster=devnet) | vault, mint | Программа хранит admin, минимум, счёт комиссии, флаги и итоги |
| [Vault Token Account](https://explorer.solana.com/address/4W47FZwekwTz47kuRoA9ipFPj2oL44T7adRkwmxvrUDc?cluster=devnet) | vault_tokens, mint | SPL Token, распоряжается VaultState PDA |
| [Share Mint](https://explorer.solana.com/address/8FB2rBZBfptdGgF4RhWbjUrMU7cfCdvvWJVcLD9XfBpP?cluster=devnet) | share_mint, mint | SPL Token, выпуск разрешён VaultState PDA |
| UserCard | user_card, VaultState, пользователь | Программа учитывает вклад и shares владельца |
| Два ATA пользователя | стандартные ATA для базового mint и share mint | SPL Token, подпись пользователя |

Комиссия депозита равна 1% с округлением вниз в минимальных единицах. Программа переводит её на закреплённый счёт. Для пустого Vault количество shares равно чистому вкладу. Затем расчёт равен `чистый вклад × totalShares / totalTokens`. Доля в интерфейсе равна `shares кошелька / totalShares × 100%`. При выводе Token Program через CPI сжигает shares с подписью пользователя (Burn) и переводит `shares × totalTokens / totalShares` от имени PDA (Transfer). Эти действия видны в Inner Instructions.

## Установка на macOS

Установите Git через `xcode-select --install`, если он отсутствует, и Node.js 22 с npm (проверено на 22.18). Для просмотра достаточно браузера. Для операций установите Phantom и включите тестовый режим Solana Devnet.

```bash
git clone --branch integration https://github.com/Kariyeva/week14-vault.git
cd week14-vault
npm --prefix app ci
npm --prefix app test
npm --prefix app run build
npm --prefix app run dev
```

Для существующей копии начните с npm в корне проекта. Откройте [локальное приложение](http://127.0.0.1:5173/). При занятом порте используйте адрес Vite. Повторный деплой и создание Vault не нужны. По умолчанию используется публичный RPC. При ограничениях можно задать переменную окружения `SOLANA_RPC_URL` для HTTPS Helius Devnet перед запуском Vite. Локальный прокси доступен в режиме разработки. Не добавляйте секреты в Git.

## Демо в Devnet

Предыдущие транзакции демо-Vault из истории Devnet — [депозит 10 токенов](https://explorer.solana.com/tx/5qiZbJi2DRWfH6CTWFLJZ3w6vSStgDsTKT1LBdsmxQGdT8mKETziqHozxen6ExUxBev5iFdSwEcxqcDiqGMtzzMV?cluster=devnet) и [вывод 4 shares](https://explorer.solana.com/tx/YcVtYDUj6k37vNxviiPbT1jN8QQjVRfpkxjjuGNf4FFVHxpfrhhPPqbTRLqYaunYHNvD4hEzkrEPKo4cXGxFjPd?cluster=devnet).

1. Откройте обзор, проверьте сеть, адреса, учтённые токены и shares. История показывает до пяти последних записей по адресу Vault для всех пользователей. Сумма обозначает аргумент инструкции. Для вывода это сжигаемые shares. Если RPC не возвращает подробности или IDL не знает инструкцию, доступна ссылка на транзакцию.
2. Подключите отдельный тестовый Phantom с Devnet SOL и токенами указанного mint. Если карточки нет, создайте её с подтверждением Phantom. При необходимости владелец тестовых средств может проверить пополнение через `node app/scripts/demo.cjs fund АДРЕС_PHANTOM`. Отправка с флагом `--send` требует доступа к кошельку с тестовыми средствами.
3. Проверьте отказ для нуля и превышения баланса. Введите допустимую сумму, сверьте комиссию и shares. Отмените запрос Phantom для проверки отказа, затем подтвердите депозит. Дождитесь статуса, проверьте Explorer и изменение балансов.
4. Откройте «Администратор». Сверьте адрес Vault в Swap и CLMM, рассчитайте обмен в обоих направлениях и проверьте диапазон позиции. Обе панели используют Vault стратегии Mint A. Депозит и вывод в обзоре относятся к отдельному демо-Vault Mint B.
5. Выведите часть доступных shares, проверьте Burn и Transfer в Explorer, затем отключите Phantom. Данные обновляются после подтверждения, вручную и каждые 20 секунд.

## Интеграция и ограничения

### Swap и CLMM

[Swap](app/src/swap/README.md) рассчитывает выход, минимальную сумму с учётом slippage и проверяет обмен симуляцией в Devnet. Для проверки обеих сторон без подписи выполните `node app/src/swap/simulate.mjs`. Для A → B действует лимит 50% свободного баланса A. При открытой позиции интерфейс разрешает симуляцию и блокирует отправку Swap.

`npm --prefix app test` запускает локальные тесты всех веб-модулей. Корневая команда `npm test` использует Devnet и отправляет транзакции. Для проверки без внешних отправок запускайте `tests/vault.ts` в изолированной локальной копии с тестовым валидатором и отдельным тестовым кошельком.


На [странице администратора](http://127.0.0.1:5173/#admin) верхняя карточка относится к демо-Vault для Mint B. В разделе «Позиция CLMM» используются [Vault для Mint A](https://explorer.solana.com/address/4AWPqCSaV8h4J1pVL9AtSCrL86c1VVGFfYXUrAYAuZg9?cluster=devnet) и [пул Raydium](https://explorer.solana.com/address/7z3nKcJrf1ReUBtrCMQRTKGDCQ7fYsZEnoVkhP7vC6AU?cluster=devnet). Адрес стратегии выводится из `strategy` и PDA этого Vault. [Материалы исходной реализации](README.week13.md).

Данные доступны для просмотра без кошелька. Для действий подключите Phantom администратора, указанного **в панели CLMM**, с Devnet SOL для комиссий и ренты. Контракт проверяет подпись и связь администратора с Vault. Перед подписью клиент заново читает аккаунты, симулирует операцию и показывает параметры для подтверждения.

- Без позиции выберите границы цены в B за A и лимиты. Открытие использует Mint A как базу, токены берутся из Vault. Временный ключ нового NFT используется только в памяти. Владельцем NFT становится Vault PDA.
- При открытой позиции кнопка подбора предлагает диапазон вокруг текущего тика в пределах подготовленных массивов. Границы можно изменить вручную. Ребалансировка объединяет закрытие и открытие в одной транзакции. Если любая инструкция отклонена, старая позиция сохраняется.
- «Собрать комиссии» оставляет ликвидность в пуле. Учтённые суммы позиции могут отставать от текущих комиссий. При нулевом поступлении по симуляции приложение пропускает подпись.
- «Закрыть позицию» возвращает оба токена и комиссии. Минимумы рассчитаны по симуляции с допуском 1% на основную сумму после отдельного учёта комиссий. Обратный обмен не выполняется.
- После отправки проверьте ссылку Explorer. При неопределённом статусе проверьте подпись перед повтором. Панель перечитывает данные после операции, вручную и каждые 30 секунд на открытой вкладке администратора.

### Общие стили Swap и CLMM

В [styles.css](app/src/styles.css) переменные `:root` задают поверхности (`--bg`, `--card`, `--surface`), текст (`--text`, `--muted`), акценты (`--accent`, `--light`) и статусы (`--success`, `--error`). Для своих компонентов используйте `var(--pad)` для внутренних отступов, `var(--gap)` для расстояния между блоками и `var(--radius)` для скругления. Шрифт наследуется от страницы, размеры задают `--small` и `--heading`.

Монтируйте содержимое внутри существующих `#swap` и `#clmm`. Оформление заглушки исчезнет при добавлении дочернего элемента. Обычный `button` получает основной стиль с высотой `--button-height` и радиусом `--pill`, класс `secondary` подходит для второстепенного действия. Для сообщений доступны классы `success` и `error`. Сохраняйте текст статуса рядом с цветовым обозначением.

### Подключение модулей

В `app/src/admin.js` вызов `updateAdmin` связывает оба модуля с одним подключённым кошельком. Права на операции проверяются по аккаунту стратегии Mint A независимо от прав демо-Vault. После подтверждения операции панель обновляет и соседний модуль с учётом слота подтверждения. Подтверждённое изменение CLMM сбрасывает старую котировку Swap.

- CLMM монтируется отдельно через `mountPosition`. Клиент `app/src/clmm/transactions.js` читает `SwapStrategy` и использует инструкции `open_position`, `collect_fees`, `close_position` из IDL. Тесты модуля включены в `npm --prefix app test`.
- При swap_active запрещены депозит и вывод. paused блокирует депозит. Для вывода нужны shares и на ATA, и в карточке. Итоги Vault отражают учёт контракта, рыночная оценка CLMM не рассчитывается.
- Тесты npm проверяют расчёты, ограничения, IDL и представление данных. Подписи, права реального администратора и полный сценарий Demo Day проверяются отдельно. Перед защитой запланируйте два прогона с командой и резервную видеозапись.

[Пример преподавателя для недели 14](https://github.com/0xnurda/vault-dev/commit/0da0a3b) · [Результаты CPI недели 10](README.week10.md) · [Депозит и операции Raydium недели 13](README.week13.md)
