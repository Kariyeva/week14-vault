# Задание 14 — Liquidity Vault Web MVP

Кариева Карина · AlmaU · Solana Devnet

Веб-приложение подключает Phantom, читает состояние vault и балансы кошелька, создаёт карточку пользователя и отправляет депозит и вывод. Перед подписью показывает расчёт результата и комиссию депозита 1%. При активной стратегии интерфейс отключает пополнение и вывод, как и контракт.

Используется программа из задания 13. Демо-vault создаётся для второго тестового mint этой программы, поэтому существующая позиция CLMM остаётся открытой. Результаты предыдущего задания сохранены в [README недели 13](README.week13.md).

[Пример преподавателя для недели 14](https://github.com/0xnurda/vault-dev/commit/0da0a3b) использован как ориентир по функциям. Интерфейс и клиент адаптированы под ABI этого проекта: депозит явно передаёт закреплённый в vault счёт комиссии, а состояние стратегии читается из `swap_active`. В приложении хранится только необходимая часть IDL; при наличии локальной сборки Anchor её можно обновить командой `node app/scripts/sync-idl.cjs`.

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
| 14 | Веб-интерфейс с Phantom, депозит и вывод | [Код приложения](app/) · [Скриншоты](screenshots/) |
| 15 | Итоговый проект для Solana Demo Day | [Запуск и демонстрация](#демо-в-devnet) |

## Установка и проверка

Из корня проекта:

```bash
npm --prefix app ci
npm --prefix app test
npm --prefix app run build
```

Тесты без сети проверяют точность сумм, комиссию, доли, частичный вывод, ограничения и формат инструкции Anchor.

## Демо в Devnet

При необходимости загрузите адрес своего Helius Devnet RPC в текущий сеанс WSL из локального файла. Значение используется на стороне Vite через локальный прокси и не включается в сборку:

```bash
set -a
source /home/huawei/projects/solana-week7/.env
set +a
```

Из корня проекта сначала проверьте создание демо-vault симуляцией, затем отправьте транзакцию:

```bash
node app/scripts/demo.cjs setup
node app/scripts/demo.cjs setup --send
npm --prefix app run dev
```

Откройте http://localhost:5173, переключите Phantom в Solana Devnet и подключите отдельный тестовый кошелёк. Для демо можно пополнить этот адрес существующими тестовыми токенами и Devnet SOL:

```bash
node app/scripts/demo.cjs fund АДРЕС_PHANTOM
node app/scripts/demo.cjs fund АДРЕС_PHANTOM --send
```

Нажмите «Обновить», затем «Создать карточку». В пустом vault внесите 10 токенов: ожидается 9.9 shares и комиссия 0.1 токена. Затем выведите 4 shares: ожидается 4 токена и остаток 5.9 shares. После каждого подтверждения интерфейс показывает ссылку на транзакцию в Solana Explorer.

## Проверка в Solana Devnet

Через Phantom создана карточка пользователя. После депозита 10 токенов
начислено 9.9 shares с учётом комиссии 0.1 токена. После вывода 4 shares
в кошельке осталось 14 токенов и 5.9 shares.

- [Депозит: начислено 9.9 shares](screenshots/week14-deposit.png)
- [Вывод подтверждён: осталось 5.9 shares](screenshots/week14-withdraw.png)
