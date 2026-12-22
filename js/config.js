// Station settings. This file is public, so it holds no API address or key.
// With both empty, the dashboard runs on simulated readings.
// For live data, copy your settings into js/config.local.js (ignored by git).

window.STATION_CONFIG = {
  stationName: "CPS Weather Station",

  // Leave apiUrl empty to run on simulated readings.
  apiUrl: "",
  apiKey: "",
  deviceId: 5,

  // The station logs every 10 minutes, so checking once a minute is plenty.
  refreshSeconds: 60,

  // Units the station reports in
  windUnit: "m/s",
  rainUnit: "mm",

  // Full-scale values for the wind dial and rain gauge
  windMax: 20,
  rainMax: 50
};
