'use strict';
const path = require('path');
const fs = require('fs');
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'var');
let gj = {}; try { gj = JSON.parse(fs.readFileSync(path.join(dataDir, 'google.json'), 'utf8')); } catch (e) { }
module.exports = {
  databaseUrl: process.env.DATABASE_URL || 'postgres://jmti:jmti@localhost/jmti',
  appDir: process.env.APP_DIR || path.join(__dirname, '..', 'app'),
  dataDir,
  port: Number(process.env.PORT || 8080),
  publicUrl: process.env.PUBLIC_URL || '',
  mainSheetId: '1d5Ccbo17AxQnuPYREmx3k8ucFBD7r4ED56wq0O6Ztog',
  ownerEmail: process.env.OWNER_EMAIL || 'jmagtalastruckinginc@gmail.com',
  googleClientId: process.env.GOOGLE_CLIENT_ID || gj.client_id || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || gj.client_secret || '',
  googleRefreshToken: process.env.GOOGLE_REFRESH_TOKEN || gj.refresh_token || '',
  mapsKey: process.env.MAPS_API_KEY || '',
  runTriggers: process.env.RUN_TRIGGERS !== '0',
};
