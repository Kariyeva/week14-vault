# Недели 11–12. Raydium Swap

Участница: Смайылова Жасмин
Ветка: feature/swap
Сеть: Solana Devnet

## Реализовано

- Получение информации о пуле Raydium.
- Обмен токенов в направлениях A → B и B → A.
- Расчёт ожидаемой и минимальной суммы обмена.
- Настройка slippage.
- Проверка баланса и лимита обмена.
- Проверка прав администратора.
- Форма Swap и обработка ошибок.
- Подготовка транзакции для подписания через Phantom.

## Проверка скриптов

Получение информации о пуле:

    node scripts/03-quote-swap.cjs --pool

Расчёт обмена:

    node scripts/03-quote-swap.cjs 10 1 a-to-b
    node scripts/03-quote-swap.cjs 5 0.5 b-to-a

Симуляция обмена:

    node scripts/04-execute-swap.cjs 5 1 a-to-b

Проверка slippage и лимита:

    node scripts/05-check-slippage.cjs
    node scripts/06-check-swap-limit.cjs "$(solana address)"

## Тестирование

    node --test app/src/swap/swap.test.js
    npm --prefix app test

Все 6 тестов Swap пройдены.
При проверке интеграции с Dashboard пройдены 14 из 14 тестов.

В браузере проверены оба направления обмена,
нулевая и отрицательная суммы, а также недопустимый slippage.

## Интеграция

Компонент mountSwap находится в app/src/swap/swap.js.
Сборка с интерфейсом Еркежан успешно проверена.

Для выполнения подписанного обмена необходимы актуальный IDL,
Vault базового токена пула и кошелёк администратора.

Симуляции выполнены в Devnet.
Реальные транзакции через Phantom пока не отправлялись.
