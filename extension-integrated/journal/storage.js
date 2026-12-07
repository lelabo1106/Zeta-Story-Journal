(() => {
  "use strict";

  const { emptyRoom, validateRoom, RoomFormatError, RoomConflictError } = window.ZetaJournal;
  const databaseName = "zeta-story-journal";
  const storeName = "rooms";

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = window.indexedDB.open(databaseName, 1);
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(new Error("다른 탭이 저장소를 사용하고 있습니다. 다른 도감 탭을 닫은 뒤 다시 시도해 주세요."));
      };
      request.onupgradeneeded = event => {
        if (blocked || event.oldVersion !== 0) {
          request.transaction.abort();
          return;
        }
        request.result.createObjectStore(storeName, { keyPath: "roomId" });
      };
      request.onerror = () => reject(request.error.name === "VersionError" ? new RoomFormatError() : request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked || !db.objectStoreNames.contains(storeName)) {
          db.close();
          reject(new RoomFormatError());
          return;
        }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  // Run the revision check and optional put synchronously inside the get callback.
  // Only the transaction's complete event can publish the result to the caller.
  async function accessRoom(roomId, mode, apply) {
    const db = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let result;
        let cause;
        tx.onerror = event => { cause ??= event.target.error; };
        tx.onabort = () => reject(cause ?? tx.error ?? new Error("저장소 작업이 중단되었습니다."));
        tx.oncomplete = () => cause ? reject(cause) : resolve(result);
        if (store.keyPath !== "roomId" || store.autoIncrement || store.indexNames.length) {
          cause = new RoomFormatError();
          tx.abort();
          return;
        }
        const read = store.get(roomId);
        read.onsuccess = () => {
          try {
            const current = read.result === undefined ? emptyRoom(roomId) : read.result;
            validateRoom(current, roomId);
            if (read.result !== undefined && current.revision === 0) throw new RoomFormatError();
            result = apply(current, store);
          } catch (error) {
            cause = error;
            tx.abort();
          }
        };
      });
    } finally {
      db.close();
    }
  }

  function createRoomStorage() {
    return {
      loadRoom(roomId) {
        return accessRoom(roomId, "readonly", current => current);
      },
      async saveRoom(roomId, snapshot, expectedRevision) {
        const candidate = structuredClone(snapshot);
        validateRoom(candidate, roomId);
        if (candidate.revision !== expectedRevision || !Number.isSafeInteger(expectedRevision + 1)) {
          throw new RoomFormatError();
        }
        return accessRoom(roomId, "readwrite", (current, store) => {
          if (current.revision !== expectedRevision) throw new RoomConflictError();
          if (candidate.schemaVersion < current.schemaVersion) throw new RoomFormatError();
          candidate.revision = expectedRevision + 1;
          candidate.savedAt = new Date().toISOString();
          store.put(candidate);
          return candidate;
        });
      }
    };
  }

  window.ZetaJournal.createRoomStorage = createRoomStorage;
})();
