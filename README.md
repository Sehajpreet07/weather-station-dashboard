# CPS Weather Station Dashboard

Live demo: https://sehajpreet07.github.io/weather-station-dashboard/ (simulated readings)

A live dashboard for the CPS weather station (device 5). It shows air temperature,
humidity, rainfall, wind, light intensity and pressure, with a trend chart for the
day and the most recent readings. The background sky and the effects on the page
follow the weather the station is reporting, and the theme switches between light
and dark at sunrise and sunset.

## Running it

The page is plain HTML, CSS and JavaScript, so there is nothing to install.
Serve the folder with any static server and open it in a browser:

```
python -m http.server 5173
```

Then go to http://localhost:5173

## Settings

`js/config.js` holds the public settings: units, device id and how often the
station is checked. It has no API address or key, so the dashboard runs on
simulated readings and shows a "Demo data" badge.

For live data, create `js/config.local.js` (ignored by git):

```js
Object.assign(window.STATION_CONFIG, {
  apiUrl: "your-api-address",
  apiKey: "your-api-key"
});
```

The station logs a reading every 10 minutes. The dashboard asks the API for the
current day's readings once a minute and redraws when a new one arrives.

## Previewing other weather

To see a sky that isn't happening right now, add `?sky=` to the address:

```
http://localhost:5173/?sky=rain
```

Options: `clear`, `cloudy`, `rain`, `mist`, `dusk`, `night`.
Extra effects can be added with `?fx=wind,frost,heat`.

## Notes

- Sunrise and sunset are calculated from the station's coordinates.
- The station has no cloud sensor. Cloud cover is estimated from the light sensor.
- Wind speed is in m/s, rainfall in mm, light in lux, pressure in hPa.

## Files

- `index.html` - page structure
- `css/style.css` - themes, layout, animations, sky
- `js/config.js` - public station settings
- `js/config.local.js` - private API settings, not in the repository
- `js/app.js` - fetching, calculations, drawing
