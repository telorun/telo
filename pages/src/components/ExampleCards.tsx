import Link from "@docusaurus/Link";

const EXAMPLES: { icon: string; title: string; anchor: string; body: string }[] = [
  {
    icon: "✅",
    title: "An expense that waits for a manager",
    anchor: "i-want-an-expense-approved-and-paid-exactly-once-even-if-the-app-stops",
    body: "The work stops for as long as a person takes to approve, holds nothing while it waits, and picks up when the approval arrives.",
  },
  {
    icon: "📦",
    title: "Background jobs that retry and recover",
    anchor: "i-want-to-run-background-jobs-and-watch-them-succeed-retry-fail-and-recover",
    body: "Post jobs and watch a durable queue run them: each is retried with backoff and lands as done or failed, on a page with live counts, Cancel and Requeue.",
  },
  {
    icon: "📋",
    title: "Records with an admin screen",
    anchor: "i-want-an-app-to-track-my-todos-with-an-api-and-an-admin-screen",
    body: "A web API and a screen to list, filter, create, edit and delete records (here, todos), served together from one description. No hand-written frontend.",
  },
  {
    icon: "🤖",
    title: "A support inbox an AI assistant can use",
    anchor: "i-want-to-let-an-assistant-work-my-support-inbox",
    body: "One set of ticket actions offered both as a web API for your app and as tools an AI assistant can call, without a second service to keep in sync.",
  },
];

export default function ExampleCards() {
  return (
    <>
      <div className="row">
        {EXAMPLES.map((example) => (
          <div key={example.anchor} className="col col--6 margin-bottom--md">
            <Link className="card cardLink" to={`/examples#${example.anchor}`}>
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  {example.icon}
                </div>
                <h3 className="margin-top--sm margin-bottom--none">{example.title}</h3>
              </div>
              <div className="card__body">{example.body}</div>
            </Link>
          </div>
        ))}
      </div>
      <p className="text--center">
        These are runnable examples that ship with Telo, not customer stories.{" "}
        <Link to="/examples">See all examples →</Link>
      </p>
    </>
  );
}
