import { config } from '../config.js';
import { createDatabase } from './database.js';

const db = createDatabase(config.DATABASE_PATH);
db.close();
console.log(`Migrações aplicadas com sucesso em ${config.DATABASE_PATH}`);
