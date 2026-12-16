# Последний свидетель — кооперативная детективная игра

Отдельное Node.js приложение для Render. Запуск из этой папки:

- Build: `npm install`
- Start: `npm start`
- Health check: `/health`

Создайте Web Service в Render из ветки `feature/detective-last-witness`, укажите Root Directory `detective`, Runtime Node, Build Command `npm install`, Start Command `npm start`.

Комнаты и общие заметки хранятся в памяти процесса: при перезапуске сервера комнаты сбрасываются. Это прототип для совместной игры вдвоём.
