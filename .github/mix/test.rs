
  // 临时：两个不同版本的程序，各跑一边
  fn mix_env(k: &str) -> String {
    std::env::var(k).unwrap_or_default()
  }

  async fn mix_file(name: &str) -> String {
    let path = std::path::PathBuf::from(mix_env("MIX_DIR")).join(name);
    for _ in 0..1200 {
      if let Ok(text) = std::fs::read_to_string(&path) {
        if text.ends_with('\n') {
          return text.trim().to_string();
        }
      }
      tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("等不到文件 {name}");
  }

  fn mix_put(name: &str, text: &str) {
    std::fs::write(std::path::PathBuf::from(mix_env("MIX_DIR")).join(name), format!("{text}\n")).unwrap();
  }

  #[tokio::test(flavor = "multi_thread")]
  #[ignore]
  async fn mixed_versions() {
    let (role, step, how) = (mix_env("MIX_ROLE"), mix_env("MIX_STEP"), mix_env("MIX_HOW"));
    let is_pc = role == "pc";
    let other = if is_pc { "phone" } else { "pc" };
    let dir = std::path::PathBuf::from(mix_env("MIX_DIR")).join(&role);
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = Arc::new(SessionManager::new(dir));
    let png = format!("data:image/png;base64,{}", mix_env("MIX_PNG"));
    if how != "again" {
      {
        let mut locked = mgr.inner.lock().await;
        for (n, name) in [(1, "小缪"), (3, "老三")] {
          if is_pc || how == "relay" {
            let mut acc = make_test_account(ProviderId::muse(), &uuid(n), name);
            acc.auth_state = AuthState::Authenticated;
            acc.avatar_url = is_pc.then(|| png.clone());
            locked.store.accounts.push(acc);
          }
        }
        locked.persist().unwrap();
      }
      if is_pc {
        add_group(&mgr, "最早那句").await;
      }
      if how == "relay" {
        if is_pc {
          mgr.chat_sync_start(None, &mix_env("MIX_RELAY")).await.unwrap();
          mix_put(&format!("{step}-code"), &mgr.chat_sync_code().unwrap().0);
        } else {
          mgr.chat_sync_join(None, &mix_file(&format!("{step}-code")).await).await.unwrap();
        }
      } else if is_pc {
        *mgr.chat_sync.pairing.fake.lock().unwrap() = vec![login(1, "小缪", None), login(3, "老三", None)];
        let offer = mgr.chat_pair_open(None, true).await.unwrap();
        mix_put(&format!("{step}-code"), &offer.code);
        until(&mgr, "asking").await;
        mgr.chat_pair_answer(true).unwrap();
        until(&mgr, "done").await;
      } else {
        mgr.chat_sync_join(None, &mix_file(&format!("{step}-code")).await).await.unwrap();
        until(&mgr, "done").await;
      }
    } else {
      assert!(mgr.chat_sync.linked(), "重开后应该还连着");
      mgr.start_chat_sync(None);
    }
    // 两边各说一句，都要收到对方的
    for _ in 0..600 {
      if !mgr.inner.lock().await.store.group_chats.is_empty() {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    {
      let mut locked = mgr.inner.lock().await;
      let mut m = locked.store.group_chats[0].messages.first().cloned().unwrap_or_else(|| {
        serde_json::from_value(serde_json::json!({
          "id": "x", "role": "user", "senderName": "我", "content": "", "createdAtMs": 2, "status": "done",
        }))
        .unwrap()
      });
      m.id = format!("msg-{step}-{role}");
      m.content = format!("{step} {role}");
      m.created_at_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
      locked.store.group_chats[0].messages.push(m);
      locked.persist().unwrap();
    }
    let want = format!("{step} {other}");
    let mut got = false;
    for _ in 0..900 {
      if say(&mgr).await.contains(&want) {
        got = true;
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(got, "没收到对方说的，现在有 {:?}", say(&mgr).await);
    let faces = async || {
      let locked = mgr.inner.lock().await;
      let has = locked.store.accounts.iter().filter(|a| a.avatar_url.as_deref().is_some_and(|u| u.starts_with("data:image/"))).count();
      (has, locked.store.accounts.len())
    };
    if mix_env("MIX_FACES") == "yes" {
      for _ in 0..300 {
        if faces().await == (2, 2) {
          break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
      assert_eq!(faces().await, (2, 2), "头像应该都到了");
    } else {
      tokio::time::sleep(Duration::from_secs(4)).await;
      assert_eq!(faces().await, (if is_pc { 2 } else { 0 }, 2), "号一个不少，头像还过不来");
    }
    assert!(say(&mgr).await.contains(&"最早那句".to_string()));
    tokio::time::sleep(Duration::from_secs(2)).await;
    mix_put(&format!("{step}-{role}-done"), "ok");
    mix_file(&format!("{step}-{other}-done")).await;
    assert!(mgr.chat_sync.linked());
    println!("MIX {step} {role} 版本 {} 收齐 {:?} 头像 {:?}", env!("CARGO_PKG_VERSION"), say(&mgr).await, faces().await);
  }
}
