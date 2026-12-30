// Run with cargo test --manifest-path tests/timeline/Cargo.toml
#[path = "../../core/extensions/integrations/immich/mobile/timeline/scan.rs"]
mod scan;

use rusqlite::Connection;
use scan::*;

fn photo(id: &str, year: i32) -> Photo {
    serde_json::from_value(serde_json::json!({
        "id": id, "originalFileName": "camera.jpg", "checksum": "abcd",
        "fileCreatedAt": format!("{year}-01-01T00:00:00Z"),
        "version": year.to_string(), "thumbhash": "AQID"
    }))
    .unwrap()
}

#[test]
fn interrupted_scan_resumes_and_unvisited_month_opens_offline() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let db = Connection::open(dir.path().join("offline.sqlite")).unwrap();
        initialize(&db).unwrap();
        db
    };
    let mut db = open();
    record(&mut db, "a", 1, &[photo("new", 2026)], true).unwrap();
    record(&mut db, "a", 2, &[photo("middle", 2025)], true).unwrap();
    drop(db);
    let mut db = open();
    assert_eq!(next(&db, "a").unwrap(), 3);
    assert_eq!(next(&db, "b").unwrap(), 1);
    record(&mut db, "a", 3, &[photo("old", 2020)], false).unwrap();
    drop(db);
    let page = read(&open(), "a", Some("2020-02-01"), 1, 1).unwrap();
    assert_eq!(page.items.len(), 1);
    let old = &page.items[0];
    assert_eq!(old.id, "old");
    assert_eq!(old.thumbhash.as_deref(), Some("AQID"));
    assert_eq!(old.checksum.as_deref(), Some("abcd"));
    assert_eq!(old.version, "2020");
}

#[test]
fn refresh_keeps_omitted_photos_until_individually_confirmed_removed() {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    record(
        &mut db,
        "a",
        1,
        &[
            photo("edited", 2021),
            photo("archived", 2022),
            photo("deleted", 2023),
            photo("skipped", 2024),
        ],
        false,
    )
    .unwrap();
    assert!(missing(&db, "a").unwrap().is_empty());
    finish(&mut db, "a", &[]).unwrap();
    record(&mut db, "a", 1, &[photo("new", 2026)], true).unwrap();
    assert_eq!(read(&db, "a", None, 1, 1).unwrap().items.len(), 5);
    record(&mut db, "a", 2, &[photo("edited", 2025)], false).unwrap();
    let pending = missing(&db, "a").unwrap();
    assert_eq!(pending, ["archived", "deleted", "skipped"]);
    finish(&mut db, "a", &["archived", "deleted"]).unwrap();
    let refreshed = read(&db, "a", None, 1, 1).unwrap();
    assert_eq!(
        refreshed
            .items
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        ["new", "edited", "skipped"]
    );
    assert_eq!(refreshed.items[1].version, "2025");
    assert_eq!(next(&db, "a").unwrap(), 1);
}

#[test]
fn reconnect_finishes_the_saved_cursor_then_revalidates_earlier_pages() {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    record(&mut db, "a", 1, &[photo("removed", 2026)], true).unwrap();
    record(&mut db, "a", 2, &[photo("edited", 2025)], true).unwrap();
    resume(&db, "a").unwrap();
    assert_eq!(next(&db, "a").unwrap(), 3);
    record(&mut db, "a", 3, &[photo("old", 2020)], false).unwrap();
    assert!(finish(&mut db, "a", &[]).unwrap());
    assert_eq!(next(&db, "a").unwrap(), 1);
    record(&mut db, "a", 1, &[photo("new", 2027)], true).unwrap();
    record(&mut db, "a", 2, &[photo("edited", 2026)], true).unwrap();
    record(&mut db, "a", 3, &[photo("old", 2020)], false).unwrap();
    assert_eq!(missing(&db, "a").unwrap(), ["removed"]);
    assert!(!finish(&mut db, "a", &["removed"]).unwrap());
    let saved = read(&db, "a", None, 1, 1).unwrap();
    assert_eq!(saved.items.len(), 3);
    assert_eq!(saved.items[1].version, "2026");
}

#[test]
fn pinned_album_pages_counts_and_cover_ignore_only_trashed_members() {
    let db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    for scope in ["mine", "other"] {
        for (i, id) in ["cover", "archived"].iter().enumerate() {
            let item = serde_json::to_string(&photo(id, 2026)).unwrap();
            db.execute(
                "INSERT INTO offline_album_members VALUES (?1, 'trip', ?2, ?3, NULL)",
                rusqlite::params![scope, i as i64, item],
            )
            .unwrap();
        }
    }
    let ids = |scope: &str| {
        db.prepare("SELECT json_extract(photo,'$.id') FROM visible_album_members WHERE scope=? AND album='trip' ORDER BY position")
            .unwrap().query_map([scope], |row| row.get::<_, String>(0)).unwrap()
            .collect::<Result<Vec<_>, _>>().unwrap()
    };
    db.execute_batch("INSERT INTO mobile_hidden VALUES ('mine','cover','trash','2026','{}'), ('mine','archived','archive','2026','{}')").unwrap();
    assert_eq!(ids("mine"), ["archived"]);
    assert_eq!(ids("other"), ["cover", "archived"]);
    db.execute("DELETE FROM mobile_hidden WHERE id='cover'", [])
        .unwrap();
    assert_eq!(ids("mine"), ["cover", "archived"]);
}
