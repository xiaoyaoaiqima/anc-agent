import { createApp } from '../../src/app.js';

let app;

export const config = {
  maxDuration: 30,
  api: {
    bodyParser: false,
    externalResolver: true,
  },
};

export default function handler(req, res) {
  app ??= createApp();
  app(req, res);
}
