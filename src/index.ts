import app from './app';
import preventDisabledService from './lib/preventDisabledServices';

const port = process.env.PORT || 5000;
const server = app.listen(port, () => {
  /* eslint-disable no-console */
  console.log(`Listening: http://localhost:${port}`);
  /* eslint-enable no-console */
});
// Putting up a new app file over a slow connection can take longer than Node's usual 5 minutes.
server.requestTimeout = 15 * 60 * 1000;

preventDisabledService();