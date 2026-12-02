# Binge Planner

A small web app for TV viewers who want to know how long a show will take to watch. Search for a show, pick the seasons you care about, set how many minutes you can watch per day, and see the total watch time and the date you would finish.

Built for CS318 Dynamic Websites and Applications, Assignment 3 (JavaScript and APIs).

**Live site:** <https://sheronafin-dley.github.io/binge-planner/>
**Source code:** <https://github.com/sheronafin-dley/binge-planner>

## Features

- **Search** TVmaze by title. Each result shows the premiere year, language, genres, status and network so similar titles can be told apart.
- **Select** a result to make a second request for that show's episodes.
- **Plan**: tick or untick seasons, change minutes per day and the start date. Episode count, total watch time, days to finish and finish date update immediately.
- **Canvas bar chart** of hours per season. Chosen seasons are dark, unchosen are grey. A season table below it gives the same numbers as text.
- **Feedback**: loading messages, "no results" message, error messages with a **Try again** button, fallbacks for missing images, runtimes and descriptions.
- Keyboard-friendly (labelled controls, buttons for results, visible focus, skip link) and responsive from phone to desktop.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page structure (semantic HTML) |
| `css/styles.css` | Custom styles on top of Bootstrap |
| `js/app.js` | API requests, planner calculation, Canvas chart, DOM updates |

## Run it locally

No build step and no API key are needed. The app needs an internet connection (TVmaze and the Bootstrap CDN).

1. Download or clone this repository.
2. Open `index.html` in a browser, **or** serve the folder, for example:
   ```
   python -m http.server 5188
   ```
   then visit <http://localhost:5188>.

## API requests

| Action | Request |
| --- | --- |
| Search | `GET https://api.tvmaze.com/search/shows?q=<title>` |
| Select a show | `GET https://api.tvmaze.com/shows/<id>/episodes` |

## Credits

- Show data and images: [TVmaze](https://www.tvmaze.com/), licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). API docs and terms: <https://www.tvmaze.com/api>
- [Bootstrap 5.3.3](https://getbootstrap.com/) (MIT) loaded from jsDelivr.

## Design documents

| File | What it shows |
| --- | --- |
| `docs/images/wireframe.png` | Wireframe of the interface |
| `docs/images/data-flow-diagram.png` | User action, API requests, response and screen update |
| `docs/images/desktop-plan-chart-table.jpg` | Finished interface at desktop width |
| `docs/images/phone-error-with-retry.jpg` | Error state with Try again on a phone |
