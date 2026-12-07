
const PIPEDRIVE_DOMAIN = process.env.PIPEDRIVE_DOMAIN;
const PIPEDRIVE_API_TOKEN = process.env.PIPEDRIVE_API_TOKEN;
const WEBHOOK_USERNAME = process.env.WEBHOOK_USERNAME;
const WEBHOOK_PASSWORD = process.env.WEBHOOK_PASSWORD;

const FIELDS = {
  enquiry: "d26c8eb04b3020b174ce37315624f090e7add75f",
  project: "4425cdbd911f818c1acd9836b1d61abd42613cb2",
  product: "278e98d9e46a1a3d7f0ea2e8bcf482e79eb0dd39",
  subProduct: "f3710a94a8fab86bd2c219d9cd697e99cb8ad628",
};

const PRODUCT_CODES = {
  "Ball Check Valve": "BCV",
  "Blowdown Valve": "BDV",
  "Control Valve": "CV",
  "Desuperheater": "DSH",
  "Others": "Others",
  "QCNRV": "QCNRV",
  "Spares & Servicing": "Spares",
  "Station": "Station",
  "Combined PRDS Valve": "Combine PRDS",
  "Globe Type Gate Valve": "GGC",
  "Dump Tube": "Dump Tube",
  "Automatic Blowdown System (ABS)": "ABS",
};

function clean(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return String(value.label || value.name || "").trim();
  }
  return String(value).trim();
}

async function pipedriveRequest(path, options = {}) {
  const url = `https://${PIPEDRIVE_DOMAIN}.pipedrive.com${path}`;
  const separator = path.includes("?") ? "&" : "?";

  const response = await fetch(
    `${url}${separator}api_token=${encodeURIComponent(PIPEDRIVE_API_TOKEN)}`,
    options
  );

  const result = await response.json();

  if (!response.ok || result.success === false) {
    throw new Error(result.error || `Pipedrive API error: ${response.status}`);
  }

  return result.data;
}

async function getFieldLabel(fieldCode, value) {
  if (value === null || value === undefined || value === "") return "";

  if (typeof value === "object" && value.label) {
    return clean(value.label);
  }

  const field = await pipedriveRequest(
    `/api/v2/dealFields/${encodeURIComponent(fieldCode)}`
  );

  const options = field.options || [];
  const selected = options.find(
    option => String(option.id) === String(value)
  );

  return selected ? selected.label : clean(value);
}

async function updateLeadTitle(leadId) {
  // Get the latest Lead data.
  const lead = await pipedriveRequest(
    `/api/v1/leads/${encodeURIComponent(leadId)}`
  );

  if (!lead || lead.is_archived) return "Lead unavailable or archived";

  // Get the linked organisation name.
  let organisationName = "";

  if (lead.organization_id && typeof lead.organization_id === "object") {
    organisationName = clean(lead.organization_id.name);
  }

  if (!organisationName && lead.organization_id) {
    const organisation = await pipedriveRequest(
      `/api/v2/organizations/${encodeURIComponent(
        lead.organization_id.id || lead.organization_id
      )}`
    );
    organisationName = clean(organisation?.name);
  }

  if (!organisationName) {
    return "Skipped: no linked organisation";
  }

  const getValue = key =>
    lead[key] ?? lead.custom_fields?.[key] ?? "";

  const enquiry = clean(getValue(FIELDS.enquiry));
  const project = clean(getValue(FIELDS.project));

  const [product, subProduct] = await Promise.all([
    getFieldLabel(FIELDS.product, getValue(FIELDS.product)),
    getFieldLabel(FIELDS.subProduct, getValue(FIELDS.subProduct)),
  ]);

  let productCode = "";

  if (product === "Combination" || product === "Combinations") {
    productCode = subProduct;
  } else {
    productCode = PRODUCT_CODES[product] || "";
  }

  // Do not create an incomplete title.
  if (!enquiry || !project || !productCode) {
    return "Skipped: one or more required fields are empty or unrecognised";
  }

  const newTitle = [
    organisationName,
    enquiry,
    project,
    productCode,
  ].join(" - ");

  // Prevent repeated updates and webhook loops.
  if (clean(lead.title) === newTitle) {
    return "Title already correct";
  }

  // Update ONLY the Lead title.
  await pipedriveRequest(
    `/api/v1/leads/${encodeURIComponent(leadId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: newTitle,
      }),
    }
  );

  return `Updated title: ${newTitle}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (
    !PIPEDRIVE_DOMAIN ||
    !PIPEDRIVE_API_TOKEN ||
    !WEBHOOK_USERNAME ||
    !WEBHOOK_PASSWORD
  ) {
    return res.status(500).json({ error: "Server configuration incomplete" });
  }

  const expectedAuth =
    "Basic " +
    Buffer.from(`${WEBHOOK_USERNAME}:${WEBHOOK_PASSWORD}`).toString("base64");

  if (req.headers.authorization !== expectedAuth) {
    return res.status(401).json({ error: "Unauthorised" });
  }

  try {
    const event = req.body || {};
    const meta = event.meta || {};

    if (
      meta.entity !== "lead" ||
      !["create", "change"].includes(meta.action)
    ) {
      return res.status(200).json({ message: "Event ignored" });
    }

    const leadId = meta.entity_id || event.data?.id;

    if (!leadId) {
      return res.status(400).json({ error: "Lead ID missing" });
    }

    const result = await updateLeadTitle(leadId);

    return res.status(200).json({
      success: true,
      message: result,
    });
  } catch (error) {
    console.error("Lead title automation error:", error.message);

    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}
