function openDatabase(name, stores) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      for (const store of stores) request.result.createObjectStore(store, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const database = openDatabase('mural-studio', ['walls', 'projects']);
let printDatabase;

async function operation(store, mode, action, connection = database) {
  const db = await connection;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const list = store => operation(store, 'readonly', records => records.getAll());
export const get = (store, id) => operation(store, 'readonly', records => records.get(id));
export const save = (store, record) => operation(store, 'readwrite', records => records.put(record));
export const remove = (store, id) => operation(store, 'readwrite', records => records.delete(id));
export const update = async (store, record) => {
  const found = await operation(store, 'readwrite', records => {
    const request = records.get(record.id);
    request.onsuccess = () => { if (request.result) records.put(record); };
    return request;
  });
  if (!found) throw new Error('This item has been deleted.');
};

function printRecord(mode, action) {
  printDatabase ??= openDatabase('mural-studio-print', ['runs']);
  return operation('runs', mode, action, printDatabase);
}

export const lastPrint = () => printRecord('readonly', runs => runs.get('latest'));
export const savePrint = run => printRecord('readwrite', runs => runs.put({ ...run, id: 'latest' }));
