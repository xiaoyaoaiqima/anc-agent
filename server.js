import { createApp } from './src/app.js';

const port = Number(process.env.PORT || 3400);
createApp().listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`ANC Agent at http://localhost:${port}`);
});
