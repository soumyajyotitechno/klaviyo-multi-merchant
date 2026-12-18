require("dotenv").config();
const express = require("express");
const axios = require("axios");
const { Pool } = require("pg");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "32kb" }));
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.HOST,
  database: process.env.DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.PORT,
});
const klaviyo = axios.create({
  baseURL: "https://a.klaviyo.com/api",
  timeout: 30000,
  headers: {
    Authorization: `Klaviyo-API-Key ${process.env.KLAVIYO_API_KEY}`,
    revision: process.env.KLAVIYO_API_REVISION || "2026-10-15",
    Accept: "application/vnd.api+json",
    "Content-Type": "application/vnd.api+json",
  },
});
const suffixes = [
  "total_transaction_count",
  "total_transaction_value",
  "total_transaction_value_approved",
  "total_amount_invested_approved",
];

app.patch("/update-profile", async (req, res) => {
  try {
    const token = process.env.MERCHANT_API_TOKEN;
    if (!token || !process.env.KLAVIYO_API_KEY)
      return res.status(500).json({ message: "Service configuration missing" });
    const expected = Buffer.from(`Bearer ${token}`);
    const supplied = Buffer.from(req.get("Authorization") || "");
    if (
      expected.length !== supplied.length ||
      !crypto.timingSafeEqual(expected, supplied)
    )
      return res.status(401).json({ message: "Unauthorized" });
    const { partner_id, member_id } = req.query;
    if (
      typeof partner_id !== "string" ||
      !partner_id.trim() ||
      typeof member_id !== "string" ||
      !member_id.trim()
    )
      return res
        .status(400)
        .json({ message: "partner_id and member_id are required" });
    const { rows } = await pool.query(
      `SELECT table_prefix FROM aura_partner WHERE partner_id = $1 AND active = 1`,
      [partner_id],
    );
    if (rows.length !== 1 || !rows[0].table_prefix?.trim())
      return res
        .status(404)
        .json({ message: "Active merchant with a prefix not found" });
    const prefix = rows[0].table_prefix.trim().replace(/_+$/, "");
    if (!prefix)
      return res.status(400).json({ message: "Invalid merchant prefix" });
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
      return res.status(400).json({ message: "A JSON object is required" });
    const properties = {};
    for (const suffix of suffixes) {
      const name = `${prefix}_${suffix}`;
      if (Object.prototype.hasOwnProperty.call(req.body, name)) {
        const value = req.body[name];
        if (
          (typeof value !== "number" &&
            (typeof value !== "string" || !value.trim())) ||
          !Number.isFinite(Number(value))
        )
          return res
            .status(400)
            .json({ message: `Invalid numeric value for ${name}` });
        properties[name] = Number(value);
      }
    }
    if (!Object.keys(properties).length)
      return res
        .status(400)
        .json({ message: `No supported ${prefix}_ properties supplied` });
    const result = await klaviyo.get("/profiles/", {
      params: { filter: `equals(external_id,${JSON.stringify(member_id)})` },
    });
    const profiles = result.data.data || [];
    if (profiles.length === 0)
      return res
        .status(404)
        .json({ message: "Klaviyo profile not found for member_id" });
    if (profiles.length !== 1 || result.data.links?.next)
      return res
        .status(409)
        .json({ message: "Multiple Klaviyo profiles match member_id" });
    const id = profiles[0].id;
    await klaviyo.patch(`/profiles/${encodeURIComponent(id)}`, {
      data: { type: "profile", id, attributes: { properties } },
    });
    return res
      .status(200)
      .json({
        message: "Merchant properties updated",
        partner_id,
        member_id,
        properties_updated: Object.keys(properties),
      });
  } catch (error) {
    console.error(
      "Profile update failed:",
      error.response?.status || error.message,
    );
    return res
      .status(error.response ? 502 : 500)
      .json({
        message: "Profile update failed",
        upstream_status: error.response?.status,
      });
  }
});

if (require.main === module) {
  const port = Number(process.env.SERVICE_PORT || 3000);
  app.listen(port, "127.0.0.1", () =>
    console.log(`Klaviyo test service listening on http://127.0.0.1:${port}`),
  );
}
module.exports = app;
