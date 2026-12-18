//! Offline country lookup for peer IPs (DB-IP Lite Country, CC BY 4.0).

use maxminddb::{path, Reader};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static DB_PATH: OnceLock<PathBuf> = OnceLock::new();
static READER: OnceLock<Option<Reader<Vec<u8>>>> = OnceLock::new();

/// Remember where the bundled database lives (called once from the app setup).
pub fn init(path: PathBuf) {
    let _ = DB_PATH.set(path);
}

fn reader_for(path: &Path) -> Option<Reader<Vec<u8>>> {
    Reader::open_readfile(path).ok()
}

fn reader() -> Option<&'static Reader<Vec<u8>>> {
    READER.get_or_init(|| DB_PATH.get().and_then(|p| reader_for(p))).as_ref()
}

fn country_from(reader: Option<&Reader<Vec<u8>>>, ip: &str) -> String {
    let Ok(addr) = ip.parse::<IpAddr>() else { return String::new() };
    let Some(reader) = reader else { return String::new() };
    lookup(reader, addr)
}

/// ISO 3166-1 alpha-2 country code for a peer IP, upper-case; "" when unknown or no database.
pub fn country_of(ip: &str) -> String {
    country_from(reader(), ip)
}

fn lookup(reader: &Reader<Vec<u8>>, addr: IpAddr) -> String {
    let Ok(result) = reader.lookup(addr) else { return String::new() };
    let country: Option<&str> = result.decode_path(&path!["country", "iso_code"]).ok().flatten();
    country.map(|c| c.to_ascii_uppercase()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use maxminddb::Reader;
    use std::net::IpAddr;
    use std::path::Path;

    fn test_reader() -> Reader<Vec<u8>> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geoip/dbip-country-lite.mmdb");
        Reader::open_readfile(path).expect("bundled geoip database")
    }

    #[test]
    fn bundled_database_finds_a_country_for_a_public_address() {
        let reader = test_reader();
        assert_eq!(super::lookup(&reader, "8.8.8.8".parse().unwrap()), "US");
        assert_eq!(super::lookup(&reader, "127.0.0.1".parse().unwrap()), "");
        assert_eq!(super::lookup(&reader, "::1".parse().unwrap()), "");
    }

    #[test]
    fn bad_addresses_are_empty() {
        assert_eq!(super::country_of("not an ip"), "");
        let _: IpAddr = "8.8.8.8".parse().unwrap();
    }

    #[test]
    fn missing_or_corrupt_database_is_empty() {
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geoip/dbip-country-lite.mmdb");
        assert_eq!(super::country_from(super::reader_for(&bundled).as_ref(), "8.8.8.8"), "US");
        assert_eq!(super::country_from(None, "8.8.8.8"), "");
        assert!(super::reader_for(Path::new("no-such-geoip.mmdb")).is_none());
        let bad = std::env::temp_dir().join(format!("spool-bad-geoip-{}.mmdb", std::process::id()));
        std::fs::write(&bad, b"not a database").unwrap();
        assert!(super::reader_for(&bad).is_none());
        assert_eq!(super::country_from(super::reader_for(&bad).as_ref(), "8.8.8.8"), "");
        let _ = std::fs::remove_file(&bad);
    }
}
