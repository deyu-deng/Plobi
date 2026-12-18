    use super::*;
    use serde_json::json;

    fn sample_session(id: &str) -> CreateSessionParams {
        CreateSessionParams {
            id: id.to_string(),
            source: "desktop".to_string(),
            model: Some("claude-sonnet-4".to_string()),
            agent_id: "default".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn schema_version_and_session_lifecycle() {
        let db = SessionDb::open_in_memory().unwrap();
        assert_eq!(db.schema_version(), 21);
        assert!(db.fts_enabled());

        db.create_session(&sample_session("s1")).unwrap();
        let rec = db.get_session("s1").unwrap().unwrap();
        assert_eq!(rec.source, "desktop");
        assert_eq!(rec.agent_id, "default");
        assert!(!rec.archived);

        // Title set + resolution + conflict
        let t = db
            .set_session_title("s1", Some("  Rust   Migration\nPlan "))
            .unwrap();
        assert_eq!(t.as_deref(), Some("Rust Migration Plan"));
        assert_eq!(
            db.resolve_session_id("rust migration plan").unwrap().as_deref(),
            Some("s1")
        );

        db.create_session(&sample_session("s2")).unwrap();
        let err = db
            .set_session_title("s2", Some("Rust Migration Plan"))
            .unwrap_err();
        assert!(matches!(err, StateError::TitleConflict { .. }));

        // Compression child inherits title from ancestor without conflict
        let mut child = sample_session("s1-child");
        child.parent_session_id = Some("s1".to_string());
        db.create_session(&child).unwrap();
        db.set_session_title("s1-child", Some("Rust Migration Plan"))
            .unwrap();
        assert!(db.get_session("s1").unwrap().unwrap().title.is_none());
        assert_eq!(db.get_compression_tip("s1").unwrap(), "s1-child");

        // Archiving cascades across compression lineage
        let updated = db.set_session_archived("s1", true).unwrap();
        assert_eq!(updated, 2);
        assert!(db.get_session("s1-child").unwrap().unwrap().archived);
    }

    #[test]
    fn multimodal_messages_compaction_and_rewind() {
        let db = SessionDb::open_in_memory().unwrap();
        db.create_session(&sample_session("s-msg")).unwrap();

        let id1 = db
            .append_message(&AppendMessageParams {
                session_id: "s-msg".into(),
                role: "user".into(),
                content: Some(json!("Hello Rust")),
                ..Default::default()
            })
            .unwrap();

        let id2 = db
            .append_message(&AppendMessageParams {
                session_id: "s-msg".into(),
                role: "assistant".into(),
                content: Some(json!([
                    {"type": "text", "text": "Structured multimodal payload"}
                ])),
                tool_calls: Some(json!([{"id": "tc1", "name": "read_file"}])),
                ..Default::default()
            })
            .unwrap();

        let msgs = db.get_messages("s-msg", false, None, false).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].id, id1);
        assert!(msgs[1].content.as_ref().unwrap().is_array());

        // Rewind to id2 and verify soft-hide + restore
        let rw = db.rewind_to_message("s-msg", id2).unwrap();
        assert_eq!(rw.rewound_count, 1);
        assert_eq!(rw.new_head_id, Some(id1));
        assert_eq!(db.get_messages("s-msg", false, None, false).unwrap().len(), 1);

        let restored = db.restore_rewound("s-msg", id2).unwrap();
        assert_eq!(restored, 1);
        assert_eq!(db.get_messages("s-msg", false, None, false).unwrap().len(), 2);

        // Archive & compact
        db.archive_and_compact(
            "s-msg",
            &[AppendMessageParams {
                session_id: "s-msg".into(),
                role: "system".into(),
                content: Some(json!("Compacted summary")),
                ..Default::default()
            }],
        )
        .unwrap();

        let active = db.get_messages("s-msg", false, None, false).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].content, Some(json!("Compacted summary")));
        let all = db.get_messages("s-msg", true, None, false).unwrap();
        assert_eq!(all.len(), 3);
        assert!(all[0].compacted);
    }

    #[test]
    fn fts5_and_cjk_search_excludes_rewound_includes_compacted() {
        let db = SessionDb::open_in_memory().unwrap();
        db.create_session(&sample_session("s-search")).unwrap();

        db.append_message(&AppendMessageParams {
            session_id: "s-search".into(),
            role: "user".into(),
            content: Some(json!("Plobi Rust monorepo architecture migration")),
            ..Default::default()
        })
        .unwrap();

        let cjk_id = db
            .append_message(&AppendMessageParams {
                session_id: "s-search".into(),
                role: "user".into(),
                content: Some(json!("正在重构乌龟桌面端和主题市场")),
                ..Default::default()
            })
            .unwrap();

        let hits = db
            .search_messages("monorepo", Some("default"), None, 10)
            .unwrap();
        assert_eq!(hits.len(), 1);

        // 3+ char CJK (trigram)
        let cjk3 = db.search_messages("主题市场", None, None, 10).unwrap();
        assert_eq!(cjk3.len(), 1);

        // 2 char CJK (LIKE fallback)
        let cjk2 = db.search_messages("乌龟", None, None, 10).unwrap();
        assert_eq!(cjk2.len(), 1);

        // Rewound messages must NOT show up in search
        db.rewind_to_message("s-search", cjk_id).unwrap();
        let after_rewind = db.search_messages("乌龟", None, None, 10).unwrap();
        assert!(after_rewind.is_empty());
    }

    #[test]
    fn multi_device_lease_fencing_and_takeover() {
        let db = SessionDb::open_in_memory()
            .unwrap()
            .with_local_device_id("mac-a");
        db.create_session(&sample_session("s-lease")).unwrap();

        let acq = db
            .try_acquire_session_lease("s-lease", "mac-a", Some(60.0), Some(15.0), false, Some(1000.0))
            .unwrap();
        assert!(acq.acquired);
        assert_eq!(acq.epoch, 1);

        // Another device cannot steal before TTL + grace
        let denied = db
            .try_acquire_session_lease("s-lease", "mac-b", Some(60.0), Some(15.0), false, Some(1050.0))
            .unwrap();
        assert!(!denied.acquired);
        assert_eq!(denied.owner, "mac-a");

        // After TTL + grace, mac-b takes over (epoch bumps to 2)
        let takeover = db
            .try_acquire_session_lease("s-lease", "mac-b", Some(60.0), Some(15.0), false, Some(1080.0))
            .unwrap();
        assert!(takeover.acquired);
        assert_eq!(takeover.epoch, 2);

        // mac-a's write is now fenced out with LeaseLost
        let err = db
            .append_message(&AppendMessageParams {
                session_id: "s-lease".into(),
                role: "user".into(),
                content: Some(json!("stale write")),
                ..Default::default()
            })
            .unwrap_err();
        assert!(matches!(err, StateError::LeaseLost { epoch: 2, .. }));

        // Oplog recorded acquire + takeover
        let oplog = db.pending_session_oplog(0, 20).unwrap();
        assert_eq!(oplog.len(), 2);
        assert_eq!(oplog[0].kind, lease::OPLOG_KIND_LEASE_ACQUIRE);
        assert_eq!(oplog[1].kind, lease::OPLOG_KIND_LEASE_TAKEOVER);
        let acked = db.ack_session_oplog(oplog[1].id).unwrap();
        assert_eq!(acked, 2);
    }

    #[test]
    fn gateway_routing_roundtrip() {
        let db = SessionDb::open_in_memory().unwrap();
        db.save_gateway_routing_entry("default", "telegram:123", &json!({"session_id": "s1"}))
            .unwrap();
        let map = db.load_gateway_routing_entries("default").unwrap();
        assert_eq!(map["telegram:123"]["session_id"], "s1");
        let deleted = db
            .delete_gateway_routing_entries("default", &["telegram:123"])
            .unwrap();
        assert_eq!(deleted, 1);
    }

    #[test]
    fn ensure_agent_thread_reuses_single_continuous_conversation() {
        let db = SessionDb::open_in_memory().unwrap();
        let first = db
            .ensure_agent_thread("coder", "desktop", Some("claude-sonnet-4"), None)
            .unwrap();
        let second = db.ensure_agent_thread("coder", "desktop", None, None).unwrap();
        assert_eq!(first.id, "agent:coder");
        assert_eq!(second.id, first.id);

        // Pre-existing legacy session for an agent is reused verbatim without creating a duplicate.
        db.create_session(&CreateSessionParams {
            id: "legacy-thread-99".into(),
            source: "desktop".into(),
            agent_id: "writer".into(),
            ..Default::default()
        })
        .unwrap();
        let reused = db
            .ensure_agent_thread("writer", "desktop", None, None)
            .unwrap();
        assert_eq!(reused.id, "legacy-thread-99");
    }

    #[test]
    fn delete_and_bulk_delete_sessions_remove_messages_and_fts() {
        let db = SessionDb::open_in_memory().unwrap();
        db.create_session(&sample_session("parent-del")).unwrap();
        let mut child = sample_session("child-del");
        child.parent_session_id = Some("parent-del".into());
        db.create_session(&child).unwrap();
        db.create_session(&sample_session("bulk-1")).unwrap();
        db.create_session(&sample_session("bulk-2")).unwrap();

        db.append_message(&AppendMessageParams {
            session_id: "parent-del".into(),
            role: "user".into(),
            content: Some(json!("deleteable_unique_token_alpha")),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            db.search_messages("deleteable_unique_token_alpha", None, None, 10)
                .unwrap()
                .len(),
            1
        );

        // Deleting parent succeeds even with a child referencing parent_session_id
        assert!(db.delete_session("parent-del").unwrap());
        assert!(!db.delete_session("parent-del").unwrap());
        assert!(db.get_session("parent-del").unwrap().is_none());
        assert!(
            db.get_session("child-del")
                .unwrap()
                .unwrap()
                .parent_session_id
                .is_none()
        );
        // FTS triggers cleaned up deleted message rows
        assert!(db
            .search_messages("deleteable_unique_token_alpha", None, None, 10)
            .unwrap()
            .is_empty());

        // Bulk delete deduplicates IDs and skips missing ones
        let deleted = db
            .bulk_delete_sessions(&[
                "bulk-1".into(),
                "bulk-1".into(),
                "bulk-2".into(),
                "nonexistent".into(),
            ])
            .unwrap();
        assert_eq!(deleted, 2);
        assert!(db.get_session("bulk-1").unwrap().is_none());
        assert!(db.get_session("bulk-2").unwrap().is_none());
    }

    #[test]
    fn backup_to_produces_consistent_wal_safe_snapshot() {
        let tmp = std::env::temp_dir().join(format!("plobi-state-backup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let src_path = tmp.join("state.db");
        let dst_path = tmp.join("backup.db");

        let db = SessionDb::open(Some(&src_path)).unwrap();
        db.create_session(&sample_session("wal-s1")).unwrap();
        db.append_message(&AppendMessageParams {
            session_id: "wal-s1".into(),
            role: "user".into(),
            content: Some(json!("committed via wal")),
            ..Default::default()
        })
        .unwrap();

        let bytes = db.backup_to(&dst_path).unwrap();
        assert!(bytes > 0);
        assert!(dst_path.is_file());

        let restored = SessionDb::open_read_only(&dst_path).unwrap();
        let msgs = restored.get_messages("wal-s1", false, None, false).unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].content, Some(json!("committed via wal")));

        let _ = std::fs::remove_dir_all(&tmp);
    }
