function openDatabase(name, stores, initialize) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      for (const store of stores) request.result.createObjectStore(store, { keyPath: 'id' });
      initialize?.(request.transaction);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const database = openDatabase('mural-studio', ['walls', 'projects']);
let printDatabase;
let markerDatabase;

const starterMarkers = [
  ['pink', 'Pink', '#ee587c'], ['graphic-green', 'Graphic Green (teal)', '#008c95'],
  ['orange-1', 'Orange 1', '#f88b08'], ['purple', 'Purple', '#7948bb'],
  ['lime', 'Lime green', '#80c728'], ['red-1', 'Red 1', '#e32952'],
  ['blue', 'Blue', '#035bbb'], ['green', 'Green', '#008654'],
  ['orange-2', 'Orange 2', '#f47209'], ['red-2', 'Red 2', '#e82c25'],
  ['violet', 'Violet', '#532d92'], ['brown', 'Brown', '#81502f'],
  ['yellow-1', 'Yellow 1', '#ffd214'], ['cyan', 'Light blue (cyan)', '#00a7d8'],
  ['black', 'Black', '#242424'], ['yellow-2', 'Yellow 2', '#f5c712'], ['magenta', 'Magenta', '#d40078'],
];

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

function markerRecord(mode, action) {
  markerDatabase ??= openDatabase('mural-studio-colors', ['markers'], transaction => {
    const markers = transaction.objectStore('markers');
    for (const [id, name, color] of starterMarkers) markers.add({ id, name, color });
  });
  return operation('markers', mode, action, markerDatabase);
}

export const listMarkers = () => markerRecord('readonly', records => records.getAll());
export const saveMarker = marker => markerRecord('readwrite', records => records.put(marker));
export const removeMarker = id => markerRecord('readwrite', records => records.delete(id));

function printRecord(mode, action) {
  printDatabase ??= openDatabase('mural-studio-print', ['runs']);
  return operation('runs', mode, action, printDatabase);
}

export const lastPrint = () => printRecord('readonly', runs => runs.get('latest'));
export const savePrint = run => printRecord('readwrite', runs => runs.put({ ...run, id: 'latest' }));
