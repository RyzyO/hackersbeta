# Event boards and alerts

## Surprise finish

The app and website read leaderboards from here, not from the score sheets. Until an admin reveals the results (Admin, Results reveal), nobody is shown more than the first 14 holes a player finished, counted from the hole their group started on. Cards are cut the same way. The alerts read the same board.

The Google Sheets themselves are still open to anyone who has their address.

## Alerts

Pushes, every five minutes during the event weekend only:

- **Tee times:** half an hour before, to the players in that group. Needs a time on the group in Admin Event (Friday and Sunday shotguns too).
- **Saturday:** a new leader, once three players are through nine.
- **Sunday:** a new best nett score in the clubhouse.

Each alert is sent once. A leader who loses the lead and takes it back is not announced again.

Clear last year's scores from the leaderboard sheets before the weekend, or they will be announced.

## Deploy

    npm install
    npx wrangler secret put ONESIGNAL_REST_API_KEY
    npm run deploy

`npm test` checks what would be sent. `npx wrangler tail` shows each send.

Each year, change `EVENT_ID` and `DAYS` in `src/alerts.js`.
