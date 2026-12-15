/**
 * Low-level helpers for TallyPrime's XML: escaping what we send, cleaning and
 * parsing what comes back, and reading Tally's value conventions (Yes/No,
 * signed amounts, YYYYMMDD dates).
 *
 * Pure and runtime-agnostic: runs in the Worker and under `bun test`.
 */

import { XMLParser, XMLValidator } from "fast-xml-parser";

/** A parsed XML element: attributes under `@_name`, text under `#text`. */
export type XmlNode = { [key: string]: unknown };

/** Escapes text for an XML element or attribute value. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Removes what Tally emits but no XML parser accepts: character references
 * to control characters (`&#4;` appears in exported names) and raw control
 * characters other than tab and newline.
 */
export function sanitizeTallyXml(xml: string): string {
  return (
    xml
      .replace(/&#(?:x0*(?:[0-8bcef]|1[0-9a-f])|0*(?:[0-8]|1[1-2]|1[4-9]|2[0-9]|3[01]));/gi, "")
      // eslint-disable-next-line no-control-regex -- matching control characters is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  );
}

/** Repeating elements we always want as arrays, even when Tally sends one. */
const ALWAYS_ARRAY = new Set([
  "COMPANY",
  "LEDGER",
  "VOUCHER",
  "ALLLEDGERENTRIES.LIST",
  "LEDGERENTRIES.LIST",
  "BILLALLOCATIONS.LIST",
  "LINEERROR",
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ALWAYS_ARRAY.has(name),
});

const orderedParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  trimValues: true,
  preserveOrder: true,
});

/**
 * Sanitizes and validates. The parser alone accepts truncated XML (an
 * unclosed `<COLLECTION>` parses as an empty one), which a reconcile would
 * read as "every voucher deleted", so nothing is parsed until it validates.
 */
function cleanAndValidate(xml: string): string {
  const clean = sanitizeTallyXml(xml);
  const verdict = XMLValidator.validate(clean);
  if (verdict !== true) {
    throw new TallyXmlError("Tally sent XML we couldn't read.", {
      cause: new Error(verdict.err.msg),
    });
  }
  return clean;
}

/** Parses Tally's XML into nested objects. Throws `TallyXmlError` on malformed XML. */
export function parseTallyXml(xml: string): XmlNode {
  const clean = cleanAndValidate(xml);
  try {
    return parser.parse(clean) as XmlNode;
  } catch (error) {
    throw new TallyXmlError("Tally sent XML we couldn't read.", { cause: error });
  }
}

/** One element in document order: its tag name and its children (or text). */
export type OrderedNode = { tag: string; children: OrderedNode[]; text: string };

/**
 * Parses keeping sibling order, for reports like Bills Receivable where a bill
 * is a run of sibling elements rather than one element.
 */
export function parseTallyXmlOrdered(xml: string): OrderedNode[] {
  const clean = cleanAndValidate(xml);
  let raw: unknown;
  try {
    raw = orderedParser.parse(clean);
  } catch (error) {
    throw new TallyXmlError("Tally sent XML we couldn't read.", { cause: error });
  }
  return toOrdered(raw);
}

/** Converts fast-xml-parser's preserveOrder output into `OrderedNode`s. */
function toOrdered(raw: unknown): OrderedNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: OrderedNode[] = [];
  for (const entry of raw as Record<string, unknown>[]) {
    for (const [tag, value] of Object.entries(entry)) {
      if (tag === ":@" || tag === "#text") continue;
      const children = toOrdered(value);
      const textEntry = Array.isArray(value)
        ? (value as Record<string, unknown>[]).find((child) => "#text" in child)
        : undefined;
      nodes.push({ tag, children, text: textEntry ? String(textEntry["#text"]).trim() : "" });
    }
  }
  return nodes;
}

/** Raised for XML we can't parse and for requests Tally reports as failed. */
export class TallyXmlError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TallyXmlError";
  }
}

/** The text of an element that may carry attributes (`<GUID TYPE="String">…</GUID>`). */
export function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === "object") return text((value as XmlNode)["#text"]);
  return "";
}

/** An element's attribute, or "". */
export function attr(node: XmlNode, name: string): string {
  return text(node[`@_${name}`]);
}

/** Tally's logical values are "Yes" and "No". */
export function yes(value: unknown): boolean {
  return text(value).toLowerCase() === "yes";
}

/** Child elements as an array, whether Tally sent none, one or many. */
export function list(value: unknown): XmlNode[] {
  if (value === undefined || value === null || value === "") return [];
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is XmlNode => typeof item === "object" && item !== null,
  );
}

/** Finds every element with `tag` anywhere under `node`, depth-first. */
export function findAll(node: unknown, tag: string): XmlNode[] {
  const found: XmlNode[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, child] of Object.entries(value as XmlNode)) {
      if (key === tag) {
        // Text-only elements (`<LINEERROR>…</LINEERROR>`) parse to strings;
        // wrap them so `text()` reads them like any other element.
        for (const item of Array.isArray(child) ? child : [child]) {
          if (typeof item === "object" && item !== null) found.push(item as XmlNode);
          else if (item !== undefined && item !== null && item !== "")
            found.push({ "#text": String(item) });
        }
      } else if (!key.startsWith("@_")) visit(child);
    }
  };
  visit(node);
  return found;
}

/**
 * A signed Tally amount as a decimal string, or null when there's no number.
 *
 * Tally writes debits negative and credits positive. A foreign-currency amount
 * reads `-$100.00 @ ₹ 83.00/$ = -₹ 8300.00`; only the rupee value after the
 * last `=` is taken. Kept as a string so paise are never rounded through a
 * float.
 */
export function tallyAmount(value: unknown): string | null {
  let raw = text(value);
  if (raw === "") return null;
  const equals = raw.lastIndexOf("=");
  if (equals !== -1) raw = raw.slice(equals + 1);
  const cleaned = raw.replace(/[₹,\s]|Rs\.?/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return cleaned;
}

/** True when the signed amount is a foreign-currency one (Tally's `@` form). */
export function isForeignAmount(value: unknown): boolean {
  return text(value).includes("@");
}

/** The absolute value of a signed decimal string, with exactly two decimals. */
export function absoluteMoney(signed: string): string {
  const unsigned = signed.startsWith("-") ? signed.slice(1) : signed;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const paise = (fraction + "00").slice(0, 2);
  // Tally keeps two decimals for rupee amounts; a third digit is dropped, not rounded.
  return `${whole.replace(/^0+(?=\d)/, "")}.${paise}`;
}

/** True when a signed decimal string is negative (a debit in Tally). */
export function isDebit(signed: string): boolean {
  return signed.startsWith("-") && /[1-9]/.test(signed);
}

/** Tally's `YYYYMMDD` date as ISO `YYYY-MM-DD`, or "" when it isn't one. */
export function tallyDate(value: unknown): string {
  const raw = text(value);
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

/** ISO `YYYY-MM-DD` as Tally's `YYYYMMDD`. */
export function toTallyDate(iso: string): string {
  return iso.replace(/-/g, "");
}

/** True when `tag` appears anywhere under `node`, even as an empty element. */
export function hasElement(node: unknown, tag: string): boolean {
  if (Array.isArray(node)) return node.some((item) => hasElement(item, tag));
  if (typeof node !== "object" || node === null) return false;
  return Object.entries(node as XmlNode).some(
    ([key, child]) => key === tag || hasElement(child, tag),
  );
}
