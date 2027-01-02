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

#[path = "../../core/extensions/integrations/immich/mobile/timeline/catalog.rs"]
mod catalog;
use catalog::*;

#[test]
fn offline_stack_uses_the_current_accounts_known_owned_members_only() {
    use serde_json::json;
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    for scope in ["mine", "other"] {
        let mut batch = Vec::new();
        for (i, id) in ["cover", "older", "trash", "shared", "gone"]
            .iter()
            .enumerate()
        {
            batch.push(
                json!({"type":"AssetV2","ack":format!("AssetV2|{i}"), "data":{
                    "id":id, "ownerId":if *id=="shared" {"partner"} else {"owner"},
                    "type":"IMAGE", "stackId":"same-stack", "visibility":"timeline",
                    "originalFileName":format!("{scope}-{id}.jpg"),
                    "fileCreatedAt":format!("202{}-01-03T08:00:00Z", 5-i),
                    "deletedAt": (*id=="trash").then_some("2026-03-28"),
                }}),
            );
        }
        batch.push(json!({"type":"StackV1","ack":"StackV1|1",
            "data":{"id":"same-stack","primaryAssetId":"cover"}}));
        batch.push(json!({"type":"SyncCompleteV1","ack":"SyncCompleteV1|1","data":{}}));
        apply_batch(&mut db, scope, "s", "owner", &batch).unwrap();
    }
    // A cached stack summary can still name a member after its deletion.
    let deleted = json!({"type":"AssetDeleteV1","ack":"AssetDeleteV1|1","data":{"assetId":"gone"}});
    apply_batch(&mut db, "mine", "s", "owner", &[deleted]).unwrap();
    let members = |db: &Connection, scope, id| {
        stack_members(db, scope, "owner", id)
            .unwrap()
            .into_iter()
            .map(|p| p.original_file_name)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        members(&db, "mine", "older"),
        ["mine-cover.jpg", "mine-older.jpg"]
    );
    assert_eq!(
        members(&db, "other", "cover"),
        ["other-cover.jpg", "other-older.jpg", "other-gone.jpg"]
    );
    for id in ["gone", "trash", "shared", "unknown"] {
        assert!(members(&db, "mine", id).is_empty());
    }
    let removed =
        json!({"type":"StackDeleteV1","ack":"StackDeleteV1|1","data":{"stackId":"same-stack"}});
    apply_batch(&mut db, "mine", "s", "owner", &[removed]).unwrap();
    assert!(members(&db, "mine", "cover").is_empty());
    assert_eq!(members(&db, "other", "cover").len(), 3);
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
    update_favorites(&db, "mine", &[one]).unwrap();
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

#[test]
fn sync_progress_and_assets_survive_a_lost_acknowledgement() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let db = Connection::open(dir.path().join("catalog.sqlite")).unwrap();
        initialize(&db).unwrap();
        db
    };
    let event = serde_json::json!({"type":"AssetV2", "ack":"AssetV2|11", "data":{
        "id":"old", "ownerId":"owner", "originalFileName":"sun.jpg", "fileCreatedAt":"2020-01-03T08:00:00Z",
        "checksum":"abcd", "type":"IMAGE", "isFavorite":false,"visibility":"timeline"
    }});
    let apply =
        |batch: &[serde_json::Value]| apply_batch(&mut open(), "a", "session", "owner", batch);
    for _ in 0..2 {
        assert_eq!(apply(std::slice::from_ref(&event)).unwrap(), ["AssetV2|11"]);
        let status = progress(&open(), "a", "session").unwrap();
        assert_eq!(status.count, 1);
        assert!(!status.complete);
    }
    let complete =
        serde_json::json!({"type":"SyncCompleteV1", "ack":"SyncCompleteV1|15","data":{}});
    assert!(apply(&[complete.clone(), serde_json::json!({})]).is_err());
    assert!(!progress(&open(), "a", "session").unwrap().complete);
    apply(&[complete]).unwrap();
    assert!(progress(&open(), "a", "session").unwrap().complete);
    assert!(!progress(&open(), "a", "other").unwrap().complete);
    assert!(!progress(&open(), "b", "session").unwrap().complete);
    let page = read(&open(), "a", Some("2020-02-01"), 1, 1).unwrap();
    assert_eq!(page.items[0].original_file_name, "sun.jpg");
}

#[test]
fn lookup_returns_every_exact_copy_and_capture_candidate_for_only_the_current_account() {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    for scope in ["mine", "other"] {
        for (i, id) in ["asset", "copy", "redacted"].iter().enumerate() {
            let hash = if i < 2 { "abcd" } else { "dcba" };
            let event = serde_json::json!({"type":"AssetV2","ack":format!("AssetV2|{i}"),"data":{
                "id":id,"originalFileName":format!("{id}.jpg"),"checksum":hash,
                "type":"IMAGE","ownerId":"owner","visibility":"timeline","isFavorite":false
            }});
            apply_batch(&mut db, scope, "s", "owner", &[event]).unwrap();
        }
    }
    let evidence = matches(
        &db,
        "mine",
        "s",
        "owner",
        &["abcd".into()],
        &["REDACTED.jpg".into()],
    )
    .unwrap();
    assert_eq!(evidence.copies.len(), 3);
    assert_eq!(evidence.copies[0]["owned"], true);
    assert!(!evidence.complete);
}

#[test]
fn chosen_copy_is_scoped_and_invalidated_without_silent_retargeting() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let db = Connection::open(dir.path().join("prefs.sqlite")).unwrap();
        initialize(&db).unwrap();
        db
    };
    let get = |scope| {
        matches(&open(), scope, "s", "me", &["hash".into()], &[])
            .unwrap()
            .preferences
    };
    for id in ["a", "b"] {
        let data = serde_json::json!({"id":id,"originalFileName":"sun.jpg","type":"IMAGE","ownerId":"me","checksum":"hash","visibility":"timeline"});
        apply_batch(
            &mut open(),
            "acct",
            "s",
            "me",
            &[serde_json::json!({"type":"AssetV2","ack":format!("AssetV2|{id}"),"data":data})],
        )
        .unwrap();
    }
    let candidates = ["a".into(), "b".into()];
    assert!(prefer(&mut open(), "acct", "me", "hash", "a", &candidates[..1]).is_err());
    prefer(&mut open(), "acct", "me", "hash", "b", &candidates).unwrap();
    assert_eq!(get("acct")["hash"], "b");
    assert!(get("another").is_empty());
    let deleted =
        serde_json::json!({"type":"AssetDeleteV1","ack":"AssetDeleteV1|c","data":{"assetId":"b"}});
    apply_batch(&mut open(), "acct", "s", "me", &[deleted]).unwrap();
    assert_eq!(get("acct")["hash"], "");
    assert!(prefer(&mut open(), "acct", "me", "hash", "b", &candidates).is_err());
}

#[test]
fn reset_and_late_deltas_preserve_known_evidence_until_the_new_catalog_is_complete() {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    let send = |db: &mut Connection, kind: &str, seq: &str, data: serde_json::Value| {
        let event = serde_json::json!({"type":kind,"ack":format!("{kind}|{seq}"),"data":data});
        apply_batch(db, "mine", "s", "owner", &[event]).unwrap();
    };
    let get = |db: &Connection| matches(db, "mine", "s", "owner", &["abcd".into()], &[]).unwrap();
    let image = serde_json::json!({"id":"a","ownerId":"owner","type":"IMAGE","originalFileName":"sun.jpg","checksum":"abcd","visibility":"timeline"});
    send(&mut db, "AssetV2", "10", image.clone());
    send(&mut db, "SyncCompleteV1", "11", serde_json::json!({}));
    assert!(get(&db).complete);
    send(&mut db, "SyncResetV1", "reset", serde_json::json!({}));
    assert!(!get(&db).complete);
    assert_eq!(get(&db).copies.len(), 1);
    send(&mut db, "AssetV2", "12", image.clone());
    let mut partner = image.clone();
    partner["ownerId"] = serde_json::json!("partner");
    partner["id"] = serde_json::json!("b");
    send(&mut db, "PartnerAssetV2", "13", partner);
    send(
        &mut db,
        "AlbumV3",
        "14",
        serde_json::json!({"id":"trip","name":"Travel"}),
    );
    send(
        &mut db,
        "AlbumToAssetV1",
        "15",
        serde_json::json!({"assetId":"a","albumId":"trip"}),
    );
    send(
        &mut db,
        "AssetExifV1",
        "16",
        serde_json::json!({"assetId":"a","rating":4}),
    );
    send(
        &mut db,
        "AssetExifV1",
        "15",
        serde_json::json!({"assetId":"a","rating":1}),
    );
    send(&mut db, "SyncCompleteV1", "17", serde_json::json!({}));
    let evidence = get(&db);
    assert!(evidence.complete);
    assert_eq!(evidence.copies.len(), 2);
    let own = evidence.copies.iter().find(|c| c["owned"] == true).unwrap();
    assert_eq!(own["albums"][0], "Travel");
    assert_eq!(own["rating"], 4);
    send(
        &mut db,
        "AssetDeleteV1",
        "18",
        serde_json::json!({"assetId":"a"}),
    );
    send(&mut db, "AssetV2", "12", image);
    assert_eq!(get(&db).copies.len(), 1);
    assert_eq!(get(&db).copies[0]["owned"], false);
}

#[test]
fn moving_an_owned_photo_updates_evidence_immediately_and_only_final_deletion_removes_it() {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&db).unwrap();
    let get = |db: &Connection| {
        matches(db, "mine", "s", "owner", &["abcd".into()], &[])
            .unwrap()
            .copies
    };
    let mut first = photo("first", 2025);
    first.archived = Some(true);
    first.favorite = Some(true);
    let second = photo("second", 2025);
    let remember = |db: &Connection, state: &str, item: &Photo| {
        record_location(db, "mine", "s", "owner", state, std::slice::from_ref(item)).unwrap()
    };
    remember(&db, "archive", &first);
    assert_eq!(get(&db)[0]["state"], "archive");
    assert_eq!(favorites(&db, "mine").unwrap().len(), 1);
    remember(&db, "trash", &first);
    assert!(favorites(&db, "mine").unwrap().is_empty());
    assert_eq!(get(&db)[0]["state"], "trash");
    remember(&db, "archive", &first);
    assert_eq!(get(&db)[0]["state"], "archive");
    assert!(read(&db, "mine", None, 1, 1).unwrap().items.is_empty());
    remember(&db, "timeline", &second);
    assert_eq!(get(&db).len(), 2);
    for (id, left) in [("first", 1), ("second", 0)] {
        let deleted = serde_json::json!({"type":"AssetDeleteV1","ack":format!("AssetDeleteV1|{id}"),"data":{"assetId":id}});
        apply_batch(&mut db, "mine", "s", "owner", &[deleted]).unwrap();
        assert_eq!(get(&db).len(), left);
    }
    assert!(read(&db, "mine", None, 1, 1).unwrap().items.is_empty());
}

#[path = "../../core/extensions/integrations/immich/mobile/edits/reconcile.rs"]
mod reconcile;

#[test]
fn edit_sync_only_asks_about_divergent_changes_since_the_last_shared_version() {
    use reconcile::{Decision::*, decide};
    let base = Some("shared");
    assert_eq!(decide(base, "shared", "new", "blank"), Pull);
    assert_eq!(decide(base, "new", "shared", "blank"), Push);
    assert_eq!(decide(base, "new", "new", "blank"), Agreed);
    assert_eq!(decide(base, "warm", "mono", "blank"), Compare);
    assert_eq!(decide(None, "warm", "mono", "blank"), Independent);
    assert_eq!(decide(None, "blank", "mono", "blank"), Pull);
    assert_eq!(decide(None, "warm", "blank", "blank"), Push);
    // A locally committed choice is still pending until Immich acknowledges it.
    assert_eq!(decide(Some("mono"), "warm+snapshot", "mono", "blank"), Push);
    assert_eq!(decide(Some("mono"), "warm+snapshot", "warm+snapshot", "blank"), Agreed);
}

#[test]
fn removing_one_account_forgets_its_photos_and_matches_after_restart_only() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let db = Connection::open(dir.path().join("remove.sqlite")).unwrap();
        initialize(&db).unwrap();
        db
    };
    let mut db = open();
    let mut item = photo("same-id", 2026);
    item.favorite = Some(true);
    for scope in ["mine", "other"] {
        store(&db, scope, std::slice::from_ref(&item)).unwrap();
        update_favorites(&db, scope, std::slice::from_ref(&item)).unwrap();
        let image = serde_json::json!({"id":"same-id","ownerId":"owner","type":"IMAGE","originalFileName":"sun.jpg","checksum":"abcd","visibility":"timeline","isFavorite":true});
        apply_batch(&mut db, scope, "s", "owner", &[
            serde_json::json!({"type":"AssetV2","ack":"AssetV2|a","data":image}),
            serde_json::json!({"type":"SyncCompleteV1","ack":"SyncCompleteV1|a","data":{}}),
        ]).unwrap();
    }
    remove_account(&mut db, "mine").unwrap();
    drop(db);
    let db = open();
    for (scope, count) in [("mine", 0), ("other", 1)] {
        let evidence = matches(&db, scope, "s", "owner", &["abcd".into()], &[]).unwrap();
        assert_eq!(evidence.copies.len(), count);
        assert_eq!(evidence.complete, count == 1);
        assert_eq!(favorites(&db, scope).unwrap().len(), count);
        assert_eq!(read(&db, scope, None, 1, 1).unwrap().items.len(), count);
    }
}
