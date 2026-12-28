# I want a report generated on a schedule, and to read it afterwards

`nightly-report` is the job every service ends up with: read the orders, roll them up by region, write a file, and keep what was produced. A schedule builds the report every night, a button builds one on demand, and a page lists every report that was generated.

## What you'll see

A page on `/` with a "Run now" button. Under it, a strip with the number of reports and when the latest was built, the latest rollup (orders, paid and refunded cents per region), and the list of generated reports with the time and what triggered each: `boot`, `schedule` or `manual`. The page re-reads the database every 5 seconds. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/nightly-report/telo.yaml
```

Nothing else is needed. The orders, the reports and the latest CSV file live in the app's durable directory (under `.telo/state` in the workspace). `REPORT_CRON` sets the schedule, 03:00 UTC daily by default, and `PORT` the port.

## Try this

1. Start the app. A report built at boot is already listed. [Test](tests/builds-the-report-on-demand.yaml)
2. Press "Run now". A new report appears, triggered by `manual`, and the latest rollup shows `amer`, `apac` and `emea` with their totals. [Test](tests/builds-the-report-on-demand.yaml)
3. Start it again with a schedule that fires every few seconds and watch reports triggered by `schedule` appear on their own:

   ```sh
   REPORT_CRON='*/10 * * * * *' telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/nightly-report/telo.yaml
   ```

   [Test](tests/builds-on-a-schedule.yaml)

## How it works

One sequence, `buildReport`, is the job. `Schedule.Cron` calls it with the trigger `schedule`, a boot target calls it with `boot` and the `POST /api/reports` route calls it with `manual`. The job queries the orders, rolls them up with `Collection.GroupBy`, writes the rows as CSV with `Csv.format` (quoting and spreadsheet-formula defusing included) into a file with `Fs.FileWrite` and inserts a row into `reports` holding the time, the trigger and the CSV text.

The rollup is written in the manifest: `key:` names the group and `aggregate:` reduces each group's rows with CEL, so the shape of the report is readable where it is built rather than in a `GROUP BY` or a script. The same rollup works over rows from an HTTP API or a CSV file.

The page reads one route, `GET /api/reports`. It counts and lists the rows of `reports` and reads the latest one's CSV back into rows with `Csv.parse`, so what you see is what was stored. It reads the database, not the process, so a report built by the schedule shows up on the next refresh.

## Change it

- Change `REPORT_CRON`, and set a different `timezone` on `nightly`.
- Add a `status` column to the rollup: a `cancelled` total beside `paidCents` and `refundedCents`.
- Replace the SQL query with a `HttpClient.Request` and roll up the rows an API returns.
