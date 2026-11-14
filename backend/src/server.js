import app from './app.js';
import config from './config.js';
import { testDbConnection } from './db/mysql.js';

async function startServer() {
  try {
    await testDbConnection();
    app.listen(config.port, () => {
      console.log(`Backend Taima actif sur http://localhost:${config.port}`);
    });
  } catch (err) {
    console.error('Arrêt du serveur : dépendance MySQL non satisfaite.');
    process.exit(1);
  }
}

startServer();
