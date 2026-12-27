//! Run via the private, disposable session in scripts/check-secret-service.sh.
#![cfg(target_os = "linux")]

use std::collections::HashMap;
use std::io::ErrorKind;

use codex_keyring_store::DefaultKeyringStore;
use codex_keyring_store::KeyringStore;
use secret_service::EncryptionType;
use secret_service::SecretService;

#[test]
#[ignore = "requires a disposable Secret Service and session bus"]
fn private_session() -> Result<(), Box<dyn std::error::Error>> {
    let home = std::env::var("ELPIS_KEYRING_FIXTURE")?;
    assert_eq!(std::env::var("HOME")?, home);
    assert!(std::path::Path::new(&home).join(".isolated").is_file());
    assert!(std::env::var_os("DISPLAY").is_none());
    assert!(std::env::var_os("WAYLAND_DISPLAY").is_none());
    let service = "elpis-disposable-fixture";
    let store = DefaultKeyringStore;
    let bus = SecretService::connect(EncryptionType::Dh)?;
    let collection = bus.get_default_collection()?;
    match std::env::var("ELPIS_KEYRING_CASE")?.as_str() {
        "write" => {
            assert_eq!(store.load(service, "normal")?, None);
            store.save(service, "normal", "first sample")?;
        }
        "reopen" => {
            let first = store.load(service, "normal")?;
            assert_eq!(first.as_deref(), Some("first sample"));
            store.save(service, "normal", "replacement")?;
            let saved = store.load(service, "normal")?;
            assert_eq!(saved.as_deref(), Some("replacement"));
            assert!(store.delete(service, "normal")?);
            assert_eq!(store.load(service, "normal")?, None);
            collection.create_item(
                "Earlier sample",
                HashMap::from([("service", service), ("username", "legacy")]),
                b"earlier sample",
                /*replace*/ false,
                "text/plain",
            )?;
            let legacy = store.load(service, "legacy")?;
            assert_eq!(legacy.as_deref(), Some("earlier sample"));
            store.save(service, "locked", "never printed")?;
            collection.lock()?;
        }
        "locked" => {
            assert!(collection.is_locked()?);
            let error = store.load(service, "locked").expect_err("store is locked");
            assert_eq!(std::io::Error::from(error).kind(), ErrorKind::WouldBlock);
            assert!(collection.is_locked()?);
        }
        _ => panic!("unknown fixture"),
    }
    Ok(())
}
