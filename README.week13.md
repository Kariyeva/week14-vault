# Задание 13 — управление позицией Raydium CLMM из vault

Кариева Карина · AlmaU · Solana Devnet

Vault открывает позицию Raydium CLMM, пополняет её, собирает комиссии и закрывает её через CPI. NFT позиции принадлежит vault PDA. Ребалансировка показана в Devnet: после выхода цены из исходного диапазона старая позиция закрыта, а новая открыта в диапазоне, который включает текущий тик.

[Программа задания 13](https://explorer.solana.com/address/Cbr13rbxieZvvV29kiZVwWSSWS4QuHhFrnuuuRJiZ2kq?cluster=devnet) · [Vault PDA](https://explorer.solana.com/address/4AWPqCSaV8h4J1pVL9AtSCrL86c1VVGFfYXUrAYAuZg9?cluster=devnet) · [Учебный пул](https://explorer.solana.com/address/7z3nKcJrf1ReUBtrCMQRTKGDCQ7fYsZEnoVkhP7vC6AU?cluster=devnet)

| Шаг | Подтверждённый результат | Транзакция |
|---|---|---|
| Депозит | Внесено 100 Mint A, в vault поступило 99 Mint A | [Explorer](https://explorer.solana.com/tx/4vPUm6SkzPdXXcmGKeJvfg6twAGAqX7ZLCcZ8KLGFFGH1CbALYNdcTXM1W7n6Q97AnaGJHsphmLo6uWH6JCsohVU?cluster=devnet) |
| Подготовка токенов | Vault обменял 10 Mint A на 9.961026 Mint B | [Explorer](https://explorer.solana.com/tx/556JB7JUNcUTfqVxNmbDFPDQ32T82G3uuEfvgrreW9QoadBTYTZCGXB1AnMrDf75hbK81nYQMcBZhsrZKuYavbxN?cluster=devnet) |
| Открытие позиции | Диапазон −60…60, ликвидность 763302400, NFT у vault PDA | [Explorer](https://explorer.solana.com/tx/3fVRHrYMxT4gfcLR1n8mrDrjxxAEcvSiGJzgS3ukgbnqjc16nqJxHtJVRvbUzTwvpGjDnZrM9hXKvGtvqrewbKsX?cluster=devnet) |
| Пополнение | Ликвидность выросла до 863302400 | [Explorer](https://explorer.solana.com/tx/526tZqnqHTcXzNaVSBYzT6K8EXQ5Qrse46xRUJxmV2whjhHCx27q7fNti2QZCwEoBCoTki5kHnifQQZ3HfkpFoEV?cluster=devnet) |
| Два обмена со второго кошелька | По 5 Mint A; тик изменился с −19 до −28 и остался в диапазоне | [Explorer](https://explorer.solana.com/tx/3kKNiWcVDH7vLLGrEJmLWq789DCo7da55JQKMxKcFJo5KijTQkwH3mGb8y99TMWjwajD8iEhSHa1hWFjno6x9A9a?cluster=devnet) |
| Сбор комиссий | Vault получил 0.000816 Mint A; счётчик совпал с поступлением, ликвидность не изменилась | [Explorer](https://explorer.solana.com/tx/3AWXjP1pDha5ZvFNvSLq9MA9V65keqyiMUCLr8dJgZnJVCqT9P5qMFyCG8MoqoR5LyR9jMeYhiqXMaWp4R3YipUo?cluster=devnet) |
| Выход из диапазона | После обмена 50 Mint A тик снизился до −73, ниже границы −60 | [Explorer](https://explorer.solana.com/tx/3TgreeBA7u2jasjqWiURP8ZsHdecyaT8ArhMfP5xQ3YUok893eFXq8s1rfttiRhPkvGz5dMWocVr5GzCNd1AQijJ?cluster=devnet) |
| Закрытие старой позиции | В vault вернулось 5.182507 Mint A, запись о старом NFT очищена | [Explorer](https://explorer.solana.com/tx/44sDgcmK7gsU3612NkecwV8RiXz31Mgis3TDRhMh7Hnvdt573MrrYgVZAsUccFQYVssMh4FsAdXD4K2dPNhPFb7S?cluster=devnet) |
| Открытие новой позиции | Диапазон −120…0 включает тик −73; ликвидность 820565068; NFT у vault PDA | [Explorer](https://explorer.solana.com/tx/5BmdddcGihndbWDCcjgUcbj7XFHZpc3RFEqmTz8LhCeuNV4C6tvS2ox5qitZ4db4zDor95X11rWxc5V65tQhN3ba?cluster=devnet) |

Новая позиция оставлена открытой: [аккаунт позиции](https://explorer.solana.com/address/Hu5Ytz6ChgDNDxurdDauX2sk9vYYhnRh4m5pgSXtKAbu?cluster=devnet) · [NFT mint](https://explorer.solana.com/address/7HvWjtSao8y5UgtcWMgi4YH8ihU27WrAFn7gPJd5G9w6?cluster=devnet).

## Код и проверка

- `programs/simple_vault/src/position.rs` — открытие, пополнение, сбор комиссий и закрытие позиции.
- `scripts/07-quote-position-swap.cjs`–`scripts/16-reopen-position.cjs` — сценарий демонстрации в Devnet.
- Скрипты управления позицией используют IDL из `anchor build` и локальный `SOLANA_RPC_URL`. Скрипты 09, 10 и 12–16 без `--send` только симулируют операции. Сценарий рассчитан на состояние vault в момент демонстрации; результаты уже отправленных операций можно проверить по ссылкам выше.

## Развёртывание программы в Devnet

![Program ID и подпись транзакции](screenshots/week13-deploy.jpeg)
