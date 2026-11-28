// Production entry point for single-server hosting (Hostinger Node.js).
// `npm run build` builds frontend/dist and backend/dist; this starts the API, which
// also serves the website. All settings come from environment variables
// (see backend/.env.example); these defaults only fill in what this layout implies.
const path = require('node:path');

process.env.NODE_ENV ||= 'production';
process.env.FRONTEND_DIR ||= path.join(__dirname, 'frontend', 'dist');
process.env.RUN_JOBS_IN_PROCESS ||= 'true';
process.env.MIGRATE_ON_START ||= 'true';

require('./backend/dist/server.js');
