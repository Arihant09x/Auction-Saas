import 'dotenv/config';
import { cleanEnvString } from '../sanitize-env';

export default () => ({
  port: process.env.PORT || 3000,
  database: {
    url: process.env.DATABASE_URL,
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID!,
    privateKey: process.env.FIREBASE_PRIVATE_KEY!.replace(/\\n/g, '\n'),
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
  },
  firebaseClient: {
    apiKey: cleanEnvString(process.env.FIREBASE_WEB_API_KEY),
    authDomain: cleanEnvString(process.env.FIREBASE_AUTH_DOMAIN),
    projectId: cleanEnvString(process.env.FIREBASE_PROJECT_ID),
    storageBucket: cleanEnvString(process.env.FIREBASE_STORAGE_BUCKET),
    messagingSenderId: cleanEnvString(process.env.FIREBASE_MESSAGING_SENDER_ID),
    appId: cleanEnvString(process.env.FIREBASE_APP_ID),
    measurementId: cleanEnvString(process.env.FIREBASE_MEASUREMENT_ID),
  },
  cloudinary: {
    cloudName: cleanEnvString(process.env.CLOUDINARY_CLOUD_NAME),
    apiKey: cleanEnvString(process.env.CLOUDINARY_API_KEY),
    apiSecret: cleanEnvString(process.env.CLOUDINARY_API_SECRET),
  },
  razorpay: {
    key_id: cleanEnvString(process.env.RAZORPAY_KEY_ID),
    key_secret: cleanEnvString(process.env.RAZORPAY_KEY_SECRET),
    webhook_secret: cleanEnvString(process.env.RAZORPAY_WEBHOOK_SECRET),
  },
  // ── Observability (opt-in; no-op if blank) ────────────────────────────
  sentry: {
    dsn: cleanEnvString(process.env.SENTRY_DSN || ''),
  },
  newrelic: {
    licenseKey: cleanEnvString(process.env.NEW_RELIC_LICENSE_KEY || ''),
    appName: cleanEnvString(process.env.NEW_RELIC_APP_NAME || 'auction-saas-api'),
  },
});
