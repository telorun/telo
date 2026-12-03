import Head from "@docusaurus/Head";
import Link from "@docusaurus/Link";
import useBaseUrl from "@docusaurus/useBaseUrl";
import useDocusaurusContext from "@docusaurus/useDocusaurusContext";
import CodeBlock from "@theme/CodeBlock";
import Layout from "@theme/Layout";
import TabItem from "@theme/TabItem";
import Tabs from "@theme/Tabs";
import ExampleCards from "@site/src/components/ExampleCards";
import TeloOrbit from "@site/src/components/TeloOrbit";

type SampleFile = { name: string; body: string };
type SampleCase = {
  id: string;
  label: string;
  blurb: string;
  files: SampleFile[];
  output: string;
};
type LandingSample = { cases: SampleCase[] };

export default function Home() {
  const { siteConfig } = useDocusaurusContext();
  const sample = siteConfig.customFields?.landingSample as LandingSample;
  const subheadline = siteConfig.customFields?.subheadline as string;
  const logo = useBaseUrl("/telo.svg");

  return (
    <Layout description={siteConfig.tagline}>
      <Head>
        <title>Telo — the runtime for business applications</title>
      </Head>
      <header className="hero heroBanner">
        <div className="container text--center">
          <TeloOrbit>
            <img src={logo} alt="Telo" width={96} />
            <h1 className="hero__title">Telo</h1>
          </TeloOrbit>
          <p className="hero__subtitle margin-bottom--sm">
            Business applications built right from day one.
          </p>
          <p style={{ maxWidth: 640, margin: "0 auto 1.5rem" }}>{subheadline}</p>
          <div className="heroButtons">
            <Link className="button button--primary button--lg margin-right--md" to="/learn/getting-started">
              Get started
            </Link>
            <Link className="button button--outline button--primary button--lg" to="/examples">
              See examples
            </Link>
          </div>
          <p className="margin-top--md">
            or open <a href="https://studio.telo.run">Telo Studio</a> · browse modules on the{" "}
            <a href="https://hub.telo.run">hub</a>
            {" · "}
            <Link to="/learn/what-you-get">what you get for free →</Link>
          </p>

          <div className="row heroCards margin-top--xl">
            <div className="col col--4">
              <Link className="card cardLink heroCard" to="/for-developers">
                <div className="card__header text--center">
                  <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                    🛠
                  </div>
                  <h3 className="margin-top--sm margin-bottom--none">For developers</h3>
                </div>
                <div className="card__body">
                  Mistakes get caught early and traced to the exact line to fix.
                </div>
              </Link>
            </div>
            <div className="col col--4">
              <Link className="card cardLink heroCard" to="/for-teams">
                <div className="card__header text--center">
                  <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                    🤝
                  </div>
                  <h3 className="margin-top--sm margin-bottom--none">For teams</h3>
                </div>
                <div className="card__body">
                  One description of the app that the business can review and engineering builds.
                </div>
              </Link>
            </div>
            <div className="col col--4">
              <Link className="card cardLink heroCard" to="/for-ai">
                <div className="card__header text--center">
                  <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                    ✨
                  </div>
                  <h3 className="margin-top--sm margin-bottom--none">For AI</h3>
                </div>
                <div className="card__body">
                  An assistant writes the app, Telo checks it, and a person can review what it does.
                </div>
              </Link>
            </div>
          </div>
        </div>
      </header>

      <main className="container margin-vert--xl">
        <p className="text--center" style={{ fontSize: "1.25rem", maxWidth: 720, margin: "0 auto" }}>
          Admin screens over your data, requests that wait for an approval, jobs that run every
          night, orders that must not be charged twice, assistants that work on your records.
          Developers declare them in YAML — the data, the screens, the routes and the steps — and
          Telo wires them together and runs them. Everything is checked before anything starts.
          There is no drag-and-drop screen builder.
        </p>

        <h2 className="text--center margin-top--xl margin-bottom--none">The right way is a module away</h2>
        <p className="text--center margin-bottom--lg" style={{ maxWidth: 720, marginInline: "auto" }}>
          Teams know they need an outbox, a queue and a way to survive a crash. They skip them
          because the quick version is cheaper on day one. Here the right version is a module you import and
          declare.
        </p>
        <div className="row">
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🎁
                </div>
                <h3 className="margin-top--sm margin-bottom--none">Built in</h3>
              </div>
              <div className="card__body">
                You declare nothing: request cancellation, graceful shutdown, validation on every
                call, structured logs.
              </div>
            </div>
          </div>
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  📥
                </div>
                <h3 className="margin-top--sm margin-bottom--none">Import and declare</h3>
              </div>
              <div className="card__body">
                Job queues, a transactional outbox, idempotency, durable runs, locks and rate limits
                are modules you configure instead of code you write.
              </div>
            </div>
          </div>
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🚫
                </div>
                <h3 className="margin-top--sm margin-bottom--none">Refused when wrong</h3>
              </div>
              <div className="card__body">
                An outbox write outside its transaction, an error code nothing handles, a retry that
                would resend a consumed stream: each is refused before the app runs.
              </div>
            </div>
          </div>
        </div>
        <p className="text--center margin-top--sm">
          <Link to="/learn/what-you-get">Everything you get for free →</Link>
        </p>

        <h2 className="text--center margin-top--xl margin-bottom--none">Whole applications</h2>
        <p className="text--center margin-bottom--lg">
          On the left, everything the application is. On the right, that application running.
        </p>
        <Tabs className="sampleTabs">
          {sample.cases.map((c) => (
            <TabItem key={c.id} value={c.id} label={c.label}>
              <p>{c.blurb}</p>
              <div className="row">
                <div className="col col--6 margin-bottom--md">
                  {c.files.map((f) => (
                    <CodeBlock key={f.name} language="yaml" title={f.name}>
                      {f.body}
                    </CodeBlock>
                  ))}
                </div>
                <div className="col col--6 margin-bottom--md">
                  <CodeBlock language="bash" title="Terminal">
                    {c.output}
                  </CodeBlock>
                </div>
              </div>
            </TabItem>
          ))}
        </Tabs>
        <p className="text--center margin-top--md margin-bottom--xl">
          <Link to="/learn/first-http-api">Build the first one step by step →</Link>
          {" · "}
          <Link to="/learn/static-analysis">What else is caught before it runs →</Link>
          {" · "}
          <Link to="/learn/vs-low-code">Compared to low-code platforms →</Link>
        </p>

        <div className="alert alert--warning margin-top--xl" role="note" data-nosnippet>
          <strong>Where Telo is today.</strong> The runtime, the module system, the standard
          library and the checker work. Telo is pre-1.0 on purpose: between versions your
          application files may need updating, and tooling rewrites old spellings for you. It is
          not yet recommended for production use. 1.0 is planned for when a second, Rust-based
          runtime can run everything the current Node.js one can. Telo is free to use, including
          commercially; see <Link to="/learn/licensing">Licensing</Link>.
        </div>

        <h2 className="text--center margin-top--xl margin-bottom--lg">How it works</h2>
        <div className="row margin-bottom--xl">
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  ✍️
                </div>
                <h3 className="margin-top--sm">1. Declare it</h3>
              </div>
              <div className="card__body">
                Lay out the data, the screens, the APIs and the processes, piece by piece, in YAML
                — plus expressions and schemas for the values that flow between them.
              </div>
            </div>
          </div>
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  ✅
                </div>
                <h3 className="margin-top--sm">2. Telo checks it</h3>
              </div>
              <div className="card__body">
                Mistakes get caught and explained in plain language - before anything runs.
              </div>
            </div>
          </div>
          <div className="col col--4 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🚀
                </div>
                <h3 className="margin-top--sm">3. Telo runs it</h3>
              </div>
              <div className="card__body">
                Your screens, APIs, processes and AI workflows go live, straight from the files you
                reviewed.
              </div>
            </div>
          </div>
        </div>

        <h2 className="text--center margin-top--xl margin-bottom--none">What people build with Telo</h2>
        <p className="text--center margin-bottom--lg">
          Four of Telo's working examples, described in business terms.
        </p>
        <ExampleCards />

        <h2 className="text--center margin-top--xl margin-bottom--lg">Why it is built this way</h2>
        <div className="row">
          <div className="col col--6 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🌐
                </div>
                <h3 className="margin-top--sm">Open standards</h3>
              </div>
              <div className="card__body">
                Applications are plain files in formats other tools already read (YAML, JSON Schema and the CEL expression language), so there is no proprietary language to learn or be locked into.
              </div>
            </div>
          </div>
          <div className="col col--6 margin-bottom--md">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🔍
                </div>
                <h3 className="margin-top--sm">Mistakes caught before launch</h3>
              </div>
              <div className="card__body">
                Wrong wiring and wrong value types are reported with the exact place to fix, before
                anything runs. Static analysis.
              </div>
            </div>
          </div>
          <div className="col col--6">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🧩
                </div>
                <h3 className="margin-top--sm">Built from small parts</h3>
              </div>
              <div className="card__body">
                Each capability — web serving, databases, AI — is a separate module you import and
                combine, including ones your team writes. Micro-kernel architecture.
              </div>
            </div>
          </div>
          <div className="col col--6">
            <div className="card">
              <div className="card__header text--center">
                <div style={{ fontSize: "2.5rem", lineHeight: 1 }} aria-hidden>
                  🌍
                </div>
                <h3 className="margin-top--sm">Room for other languages</h3>
              </div>
              <div className="card__body">
                Today you extend Telo in TypeScript (Rust for some native modules); the runtime is
                designed so other languages can be added.
              </div>
            </div>
          </div>
        </div>
      </main>
    </Layout>
  );
}
