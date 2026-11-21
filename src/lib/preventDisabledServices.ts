import cron from 'node-cron';

const url = process.env.BACKEND_URL as string;
function reloadWebsite() {
  fetch(url)
    .then((response) => {
      console.log(
        `Reloaded at ${new Date().toISOString()}: Status Code ${response.status}`
      );
    })
    .catch((error) => {
      console.error(
        `Error reloading at ${new Date().toISOString()}:`,
        error.message
      );
    });
}

export default function preventDisabledService(){
  // Schedule the cron job to run every 14 minutes
  cron.schedule('*/14 * * * *', () => {
    console.log('Running reloadWebsite cron job');
    reloadWebsite();
  });

}
