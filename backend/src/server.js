import http from 'node:http';
import app from './app.js';
import config from './config.js';
import { testDbConnection } from './db/mysql.js';
import { initRealtime } from './realtime.js';

async function startServer() {
  try {
    await testDbConnection();
    const server = http.createServer(app);
    initRealtime(server);
    server.listen(config.port, () => {
      console.log(`Backend Taima actif sur http://localhost:${config.port}`);
    });
  } catch (err) {
    console.error('Arrêt du serveur : dépendance MySQL non satisfaite.', err);
    process.exit(1);
  }
}

startServer();
