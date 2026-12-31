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

#[test]
fn favorite_snapshot_is_scoped_includes_old_pages_and_tracks_confirmed_changes() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let db = Connection::open(dir.path().join("offline.sqlite")).unwrap();
        initialize(&db).unwrap();
        db
    };
    let mut db = open();
    let mut one = photo("first", 2026);
    one.favorite = Some(true);
    record(&mut db, "mine", 1, &[one], false).unwrap();
    assert_eq!(favorites(&db, "mine").unwrap()[0].id, "first");
    let mut items = (0..100)
        .map(|i| photo(&i.to_string(), 2025))
        .collect::<Vec<_>>();
    for p in &mut items {
        p.favorite = Some(true);
    }
    replace_favorites(&mut db, "mine", &items).unwrap();
    items[0].favorite = Some(false);
    update_favorites(&db, "mine", &items[..1]).unwrap();
    drop(db);
    let mut db = open();
    let saved = favorites(&db, "mine").unwrap();
    assert_eq!(saved.len(), 99);
    assert!(saved.iter().all(|p| p.id != "0" && p.id != "first"));
    assert!(favorites(&db, "other").unwrap().is_empty());
    replace_favorites(&mut db, "mine", &[]).unwrap();
    assert!(favorites(&db, "mine").unwrap().is_empty());
}

#[test]
fn offline_collection_checks_each_owner_once_per_original_and_excludes_unavailable_pins() {
    let db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    let items = [
        photo("a", 2026),
        photo("b", 2025),
        photo("c", 2024),
        photo("d", 2023),
    ];
    store(&db, "mine", &items).unwrap();
    db.execute_batch(
        "
        INSERT INTO offline_albums VALUES ('mine','trip','{}');
        INSERT INTO originals VALUES ('mine','a','raw','a.jpg'), ('mine','b','b','b.jpg'),
            ('mine','c','c','c.jpg'), ('mine','d','d','d.jpg');
        INSERT INTO offline_photos(scope,asset,owner,cover,version,thumbnail,preview) VALUES
            ('mine','raw','','a','v1',X'44',X'45'),
            ('mine','raw','trip','a','v1',X'44',X'45'),
            ('mine','b','trip','b','v2',X'44',X'45'),
            ('mine','c','','c','v3',X'44',X'45'),
            ('mine','d','','d','v4',X'44',X'');
    ",
    )
    .unwrap();
    let read = |scope| pinned_photos(&db, scope, |photo, _| Ok(photo.id != "c")).unwrap();
    let pins = read("mine");
    assert_eq!(pins.len(), 2);
    assert!(pins.iter().any(|p| p.id == "a" && p.version == "v1"));
    assert!(read("other").is_empty());
    db.execute("DELETE FROM offline_photos WHERE owner=''", [])
        .unwrap();
    assert_eq!(read("mine").len(), 2);
    db.execute(
        "INSERT INTO mobile_hidden VALUES ('mine','b','trash','2025','{}')",
        [],
    )
    .unwrap();
    assert_eq!(read("mine").len(), 1);
    db.execute("DELETE FROM offline_albums", []).unwrap();
    assert!(read("mine").is_empty());
}

#[test]
fn upgrade_preserves_favorites_and_pins_from_the_old_catalog() {
    let db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    db.execute_batch("DROP TABLE mobile_favorites; ALTER TABLE offline_photos DROP COLUMN photo;")
        .unwrap();
    let mut item = photo("a", 2024);
    item.favorite = Some(true);
    store(&db, "mine", &[item]).unwrap();
    db.execute_batch(
        "INSERT INTO originals VALUES ('mine','a','raw','a.jpg');
                      INSERT INTO offline_photos VALUES ('mine','raw','','a','v0',X'44',X'45');",
    )
    .unwrap();
    initialize(&db).unwrap();
    assert_eq!(favorites(&db, "mine").unwrap()[0].id, "a");
    let pins = pinned_photos(&db, "mine", |_, _| Ok(true)).unwrap();
    assert_eq!(pins[0].version, "v0");
}
