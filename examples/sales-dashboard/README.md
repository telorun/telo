# I want a sales dashboard my users can filter, save and get by email

`sales-dashboard` declares its figures once (revenue, orders, average order) and draws them as a dashboard: this year against last, revenue by region and by month with campaigns marked over it, and the latest orders. Viewers filter it by pressing and brushing, build dashboards of their own in the browser, and receive it as a PDF.

## What you'll see

A page opening on the sales overview, with a list of dashboards behind "Dashboards". Beside the declared overview the list holds "North", a dashboard saved the way a user would save one. A "Report" page mails the overview now or opens it as a PDF, and the mail lands in a stand-in mailbox you read at `/messages` on the mailbox port (8081).

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/sales-dashboard/telo.yaml
```

Nothing else is needed. On the first start the app writes sample orders from 1 January of last year up to now into `sales.db` in the working directory; delete the file to seed it again around today. `PORT`, `MAILBOX_PORT`, `DB_FILE`, `RECIPIENT` and `REPORT_CRON` (07:00 UTC daily) override the defaults.

## Try this

1. Start the app. The overview shows this year's revenue against last year's, months with a target line and the campaigns named above the plot, and last year's total as a line over them. [Test](tests/draws-and-filters-the-sales-overview.yaml)
2. Choose "This month" under "Period". The address gains the period by its name, and the figures narrow to it. [Test](tests/draws-and-filters-the-sales-overview.yaml)
3. Press "North" in "Revenue by region". The address gains `region=North`, every other panel reads again, and the pressed chart keeps all its bars. [Test](tests/draws-and-filters-the-sales-overview.yaml)
4. Press a line of "Latest orders" to open that order. [Test](tests/draws-and-filters-the-sales-overview.yaml)
5. Open "Dashboards", then "North", press "Change", add a chart from the list, set it in the form and press "Save". Or press "New dashboard" and build your own. It is still there after a restart. [Test](tests/saves-a-dashboard.yaml)
6. Open "Report" and press "Mail it now", then read the mailbox's `/messages`: the PDF holds the same panels and rows as the page. [Test](tests/mails-the-report.yaml)
7. Start it with a schedule that fires every few seconds and watch reports arrive on their own:

   ```sh
   REPORT_CRON='*/10 * * * * *' telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/sales-dashboard/telo.yaml
   ```

   [Test](tests/mails-the-report-on-a-schedule.yaml)

## How it works

A `SemanticLayerSql.TableDataset` over the `orders` table says what can be asked of it: dimensions (`orderedAt`, `region`) and measures (`revenue`, `orders`, `averageOrder`, `revenueToDate`). Each panel of the `Dashboards.Dashboard` asks a question of a dataset and names a `Visualization` chart for the answer, so no panel holds SQL. The dashboard's `parameters`, `controls` and `filters` are what pressing and brushing write and what every panel follows.

The `Dashboards.Catalog` lists what may be used and keeps saved dashboards in two tables of the same database, under an `Authz.CelPolicy` that lets everyone save, since nobody signs in here. `DashboardUi.Api` serves it and `DashboardUi.DashboardPages` draws the list, the pages and the editor. "North" is [`dashboards/north.yaml`](dashboards/north.yaml), saved through `Dashboards.SaveDashboard` on the first start and left alone once it has been changed.

The report is one sequence: `DashboardPdf.Render` draws the overview and `Mail` sends the bytes. `Schedule.Cron` calls it, and so does the button.

## Change it

- Add a measure to `sales`, such as the largest order, and a panel showing it.
- Guard saving: replace the policy's `when: !cel "true"` with sign-in, as in the `sign-in` example.
- Replace `Mail.Capture` with the `mail-resend` module's transport to send real mail.
- Move to PostgreSQL by importing `dashboard-postgres` in place of `dashboard-sqlite`.
