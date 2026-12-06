# Independent Railway deployment

This deployment runs the API and media worker together. Railway must attach **one persistent volume at `/data`** to the service; the database and all uploads live there. Run **one replica**. A new empty volume will show an empty library until restored.

## Prepare the data

The best source is a complete copy of the campus server's `DATA_DIR`. On that server, find it with `grep '^DATA_DIR=' /home/kentung/Materiakpol1/server/.env`. Stop uploads before the final copy. A consistent archive can be made while the app and worker are stopped:

```sh
cd /home/kentung/Materiakpol1/server
sudo docker compose stop app worker
# Replace /actual/data/path and /mounted/backup with the paths on that machine.
sudo tar -C /actual/data/path -czf /mounted/backup/akpol-railway.tar.gz .
sudo docker compose up -d app worker
sha256sum /mounted/backup/akpol-railway.tar.gz
```

The archive must contain `db/akpol.sqlite` and `media/files/` at its root. If using a nightly `akpol-YYYY-MM-DD.sqlite` backup, put it at `db/akpol.sqlite` in a staging data directory. Do not copy a live `akpol.sqlite` alone: recent changes may be in its `-wal` file.

If you have a consistent database backup but cannot access the campus disk, public original files can be recovered while the public site still works. From a computer with Node 22 and enough free disk space:

```sh
mkdir -p railway-data/db
cp /path/to/akpol-YYYY-MM-DD.sqlite railway-data/db/akpol.sqlite
node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare('PRAGMA integrity_check').get());console.log('items:',db.prepare('SELECT COUNT(*) AS n FROM items').get().n)" railway-data/db/akpol.sqlite
node --disable-warning=ExperimentalWarning server/scripts/recover-public-files.mjs railway-data/db/akpol.sqlite railway-data
tar -C railway-data -czf akpol-railway.tar.gz .
sha256sum akpol-railway.tar.gz
```

The recovery script resumes interrupted downloads and reports missing originals. It cannot download private admin files. Do not deploy this partial archive as a complete replacement until the missing file list is resolved. Generated video playlists, thumbnails, and Office previews can be regenerated from originals with `node src/cli.js reprocess --missing` inside the Railway service.

## Configure Railway

1. Connect this repository with **root directory `/`**. The root `railway.json` selects `Dockerfile.railway`.
2. Attach a persistent volume mounted at `/data` **before the first deployment**. Size it for the archive, the extracted data, and future uploads. Keep the service at one replica.
3. Put `akpol-railway.tar.gz` in a private file store and create a temporary **HTTPS signed download URL**. Set `RAILWAY_RESTORE_URL` to that URL and `RAILWAY_RESTORE_SHA256` to the printed digest as Railway service variables. The startup process downloads, verifies, and extracts the archive before opening SQLite. It records completion on the volume, so later restarts do not repeat the import. Use a fresh volume if an import fails partway.
4. Deploy. Check `/api/health`, a known folder link, a PDF, and a video. Use Railway's service shell to run `node src/cli.js reprocess --missing` if the archive omitted generated media.
5. Once the Railway site is complete and verified, decide which server accepts new uploads. The two databases do **not** automatically sync. If Railway becomes the main site, update the domain's DNS and the app's public URL settings as part of a separate cutover.

The existing campus admin accounts are stored in the database and come across with it. Keep the signed URL and database archive private. Remove the two restore variables after successful import.
