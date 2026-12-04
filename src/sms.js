// Sends text messages through Twilio's REST API. With no Twilio settings it runs in
// dev mode: messages are printed to the terminal and nothing is sent.

const { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN, TWILIO_FROM: FROM } = process.env;

const devMode = !(SID && TOKEN && FROM);

async function sendSms(to, body) {
  if (devMode) {
    console.log(`[DEV SMS → ${to}] ${body}`);
    return;
  }
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: FROM, Body: body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Twilio error ${res.status}: ${text.slice(0, 300)}`);
  }
}

module.exports = { sendSms, devMode };
