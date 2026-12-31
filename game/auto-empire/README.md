# Перекуп: Автоимперия — браузерный прототип

Изолированный игровой прототип для публикации на VDS по адресу `https://panel.cobaltinc.ru/game/`.

## Сейчас реализовано
- 3D-сцена Three.js с небольшим районом: автосалон, мастерская, авторынок, автобусная остановка, свалка.
- Управление персонажем WASD, бег Shift, обзор мышью, взаимодействие E.
- Посадка в машину и вождение, управление W/S и A/D, выход F.
- Три процедурно собранных автомобиля: седан, хэтчбек, фургон.
- Стартовый автомобиль за 60 000 ₽ при стартовом балансе 100 000 ₽.
- Диагностика за 2 000 ₽, ремонт за 10 000 ₽, размещение объявления за 500 ₽.
- Покупатель с торгом, продажа, репутация и сохранение прогресса в localStorage.

## Запуск локально
Открыть `index.html` через локальный HTTP-сервер. Например:
`python3 -m http.server 8080`
Затем перейти на `http://localhost:8080/game/auto-empire/` или в каталог с index.html.

Three.js подключается как ES module с jsDelivr; интернет нужен для загрузки библиотеки и шрифта.

## Публикация
Файлы должны попасть в статический каталог VDS и отдаваться Nginx location `/game/` как alias на выделенный каталог игры. Существующий корень `panel.cobaltinc.ru/` не изменять: там работает txAdmin. Перед применением Nginx-конфига выполнять `nginx -t`, затем только reload Nginx.

## Nginx route for the requested host

The game is intended for `https://panel.cobaltinc.ru/game/`. Keep the existing txAdmin `/` reverse-proxy location unchanged. The separate snippet in `nginx-panel-location.conf` is to be included inside the already existing `server { ... }` block for `panel.cobaltinc.ru`. Copy the game files to `/var/www/auto-empire/`, run `nginx -t`, and reload Nginx only after the config test succeeds.
