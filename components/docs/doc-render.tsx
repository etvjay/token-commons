import Link from "next/link";
import { Fragment } from "react";
import { parseInline } from "@/lib/docs/inline";
import type { ApiBlock, DocBlock } from "@/lib/docs/types";
import { CodeBlock } from "./code-block";

/**
 * The block renderer.
 *
 * One switch over the content model, no markdown and no MDX at request time. A
 * heading renders its own anchor, so every heading is linkable whether or not the
 * author thought about it, and an API operation renders as a section with the
 * method, path, auth, parameters and both captured calls.
 */

function Inline({ text }: { text: string }) {
  const tokens = parseInline(text);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === "code") {
          return (
            <code className="d-inline-code" key={index}>
              {token.text}
            </code>
          );
        }
        if (token.kind === "strong") {
          return <strong key={index}>{token.text}</strong>;
        }
        if (token.kind === "link") {
          const external = /^https?:\/\//.test(token.href);
          if (external) {
            return (
              <a key={index} href={token.href} target="_blank" rel="noreferrer noopener" className="d-link">
                {token.text}
              </a>
            );
          }
          return (
            <Link key={index} href={token.href} className="d-link">
              {token.text}
            </Link>
          );
        }
        return <Fragment key={index}>{token.text}</Fragment>;
      })}
    </>
  );
}

function Anchor({ id }: { id: string }) {
  return (
    <a className="d-anchor" href={`#${id}`} aria-label="Link to this section">
      #
    </a>
  );
}

function ApiSection({ block }: { block: ApiBlock }) {
  return (
    <section className="d-api" aria-labelledby={block.id}>
      <h2 id={block.id} className="d-api-heading">
        <span className={`d-method d-method-${block.method.toLowerCase()}`}>{block.method}</span>
        <code className="d-api-path">{block.path}</code>
        <Anchor id={block.id} />
      </h2>
      <p className="d-api-summary">{block.summary}</p>
      {block.description ? (
        <p className="d-p">
          <Inline text={block.description} />
        </p>
      ) : null}

      <dl className="d-api-meta">
        <dt>Auth</dt>
        <dd>
          {block.auth === "none" ? (
            "None. Public and rate limited."
          ) : block.auth.startsWith("agent key") ? (
            <>
              Agent key. Send <code className="d-inline-code">Authorization: Bearer &lt;key&gt;</code>. Scope:{" "}
              <code className="d-inline-code">{block.auth.split("`")[1]}</code>.
            </>
          ) : (
            block.auth
          )}
        </dd>
      </dl>

      {block.parameters.length > 0 ? (
        <>
          <h3 className="d-api-sub">Parameters</h3>
          <div className="d-table-wrap">
            <table className="d-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>In</th>
                  <th>Required</th>
                  <th>Description</th>
                </tr>
              </thead>
              <tbody>
                {block.parameters.map((param) => (
                  <tr key={`${param.where}:${param.name}`}>
                    <td>
                      <code className="d-inline-code">{param.name}</code>
                    </td>
                    <td>{param.where}</td>
                    <td>{param.required ? "yes" : "no"}</td>
                    <td>{param.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <h3 className="d-api-sub">Statuses</h3>
      <ul className="d-api-statuses">
        {block.statuses.map((status) => (
          <li key={status.status}>
            <code className="d-inline-code">{status.status}</code>
            <span>{status.description}</span>
          </li>
        ))}
      </ul>

      {block.request ? (
        <>
          <h3 className="d-api-sub">Request</h3>
          <CodeBlock code={block.request.code} lang={block.request.lang} />
        </>
      ) : null}

      <h3 className="d-api-sub">
        Response, captured <span className="d-api-status-chip">{block.response.status}</span>
      </h3>
      {block.response.lang === "json" ? (
        <CodeBlock code={block.response.code} lang="json" collapsed={block.response.code.length > 4000} />
      ) : (
        <CodeBlock code={block.response.code} lang={block.response.lang} />
      )}
    </section>
  );
}

export function DocBlocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "p":
            return (
              <p className="d-p" key={index}>
                <Inline text={block.text} />
              </p>
            );
          case "h2":
            return (
              <h2 className="d-h2" id={block.id} key={index}>
                <Inline text={block.text} />
                <Anchor id={block.id} />
              </h2>
            );
          case "h3":
            return (
              <h3 className="d-h3" id={block.id} key={index}>
                <Inline text={block.text} />
                <Anchor id={block.id} />
              </h3>
            );
          case "code":
            return <CodeBlock code={block.code} lang={block.lang} label={block.label} key={index} />;
          case "list":
            return block.ordered ? (
              <ol className="d-list" key={index}>
                {block.items.map((item, i) => (
                  <li key={i}>
                    <Inline text={item} />
                  </li>
                ))}
              </ol>
            ) : (
              <ul className="d-list" key={index}>
                {block.items.map((item, i) => (
                  <li key={i}>
                    <Inline text={item} />
                  </li>
                ))}
              </ul>
            );
          case "steps":
            return (
              <ol className="d-steps" key={index}>
                {block.items.map((item, i) => (
                  <li className="d-step" key={i}>
                    <span className="d-step-n" aria-hidden="true">
                      {i + 1}
                    </span>
                    <div>
                      <p className="d-step-t">
                        <Inline text={item.title} />
                      </p>
                      <p className="d-step-b">
                        <Inline text={item.body} />
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            );
          case "table":
            return (
              <figure className="d-figure" key={index}>
                <div className="d-table-wrap">
                  <table className="d-table">
                    <thead>
                      <tr>
                        {block.head.map((cell, i) => (
                          <th key={i}>{cell}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, i) => (
                        <tr key={i}>
                          {row.map((cell, j) => (
                            <td key={j}>
                              <Inline text={cell} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {block.caption ? (
                  <figcaption className="d-caption">
                    <Inline text={block.caption} />
                  </figcaption>
                ) : null}
              </figure>
            );
          case "fields":
            return (
              <figure className="d-figure" key={index}>
                <dl className="d-fields">
                  {block.items.map((item, i) => (
                    <div className="d-field" key={i}>
                      <dt className="d-field-n">
                        <Inline text={item.name} />
                      </dt>
                      <dd className="d-field-v">
                        <Inline text={item.value} />
                      </dd>
                    </div>
                  ))}
                </dl>
                {block.caption ? (
                  <figcaption className="d-caption">
                    <Inline text={block.caption} />
                  </figcaption>
                ) : null}
              </figure>
            );
          case "note":
            return (
              <aside className={`d-note d-note-${block.tone}`} key={index}>
                {block.title ? <p className="d-note-title">{block.title}</p> : null}
                <p className="d-note-text">
                  <Inline text={block.text} />
                </p>
              </aside>
            );
          case "cards":
            return (
              <div className="d-cards" key={index}>
                {block.items.map((item, i) => (
                  <Link className="d-card" href={item.href} key={i}>
                    <span className="d-card-t">{item.title}</span>
                    <span className="d-card-b">
                      <Inline text={item.body} />
                    </span>
                  </Link>
                ))}
              </div>
            );
          case "image":
            return (
              <figure className="d-image" key={index}>
                <img src={block.src} alt={block.alt} loading="lazy" />
                {block.caption ? <figcaption className="d-caption">{block.caption}</figcaption> : null}
              </figure>
            );
          case "api":
            return <ApiSection block={block} key={index} />;
        }
      })}
    </>
  );
}
