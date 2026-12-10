# Flight-Analyser

Flight Analyser is a static web page for exploring flight logs. Open the hosted
page or open `index.html` in a desktop browser on Windows or Linux. Keep the
page assets together for offline use. Drop in an ArduPilot DataFlash BIN, PX4 ULog, CSV, TSV, JSON,
JSON Lines, or UTF-8 text log. Export other binary formats such as raw ROS
bags and MAVLink `.tlog` to CSV or JSON Lines before opening them.

- **Overview** displays the GPS route, estimated position, and main charts.
  Choose an armed interval or drag on a plot to zoom.
- **Health** checks recorded armed intervals for battery and power issues,
  GPS and estimator faults, sensor availability, vibration, and recording
  gaps. The assessment uses the full recording when no armed interval was
  recorded. Health has its own **Print / Save PDF** action.
- **Events, Signals, and Parameters** provide searchable faults, plot
  statistics, and configuration history. Signal shortcuts explain what their
  plots measure. ArduPilot parameter rows include **Meaning & docs** with
  value explanations for common settings and a link to the official reference.
- **Report** summarizes the full log with event and telemetry diagrams.
  Choose **Print / Save PDF**, select **Save as PDF** in the browser dialog,
  and turn off browser headers and footers if enabled. Markdown and JSON
  exports are also available.

The report uses recorded timestamps, event codes, and fixed rules. A logged
failsafe reason can explain a mode change. The underlying sensor, link, or
hardware cause may require additional evidence. Fault counts are counts of
log entries. The GPS-to-estimate plot measures horizontal disagreement with
logged GPS fixes within 250 ms.

## GitHub Pages

Put the static page files at the root of the `Flight-Analyser` repository.
In **Settings → Pages**, choose **Deploy from a branch**, then select your
branch and **/ (root)**. The page needs no build step. Keep flight recordings
and private reports outside the publishing folder.
[GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

GitHub serves the app files. The browser reads and processes logs locally,
with no AI service or upload. The optional OpenStreetMap link opens the
displayed coordinates in a new tab.
