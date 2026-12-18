# GeoIP data

The torrent peers list shows an ISO country code for each peer IP using the
DB-IP Lite Country database (https://db-ip.com), licensed under CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/).

IP Geolocation by DB-IP — https://db-ip.com

- `dbip-country-lite.mmdb` is the free monthly country database.
- Refresh it from `app/` with `node scripts/fetch-geoip.mjs` (downloads the
  current UTC month's `.mmdb.gz` from download.db-ip.com and gunzips it here).
- The database is read offline with the `maxminddb` crate; no IP is sent to a
  third party. If the file is missing or corrupt the country codes are empty.
