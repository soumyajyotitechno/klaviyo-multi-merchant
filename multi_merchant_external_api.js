const axios = require("axios");
const { Pool } = require("pg");

const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.HOST,
  database: process.env.DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.PORT,
});

exports.handler = async () => {
  let client;
  let successCount = 0;
  let failureCount = 0;

  console.log("Working inside merchantUpdateProfileCron");

  try {
    const apiUrl = process.env.MERCHANT_API_URL;
    if (!apiUrl) throw new Error("MERCHANT_API_URL is required");
    client = await pool.connect();

    // Assumption: partner_id identifies the merchant.
    const query = `
      WITH prev_day_merchant_member AS (
        SELECT DISTINCT
          partner_id AS merchant_id,
        member_id
    FROM aura_transactions_master
    WHERE partner_id IS NOT NULL
      AND member_id IS NOT NULL
      AND trx_source_id NOT IN ('EMILY', 'TEST')
      AND created_at >= DATE_TRUNC('day', NOW() - INTERVAL '1 day')
      AND created_at < DATE_TRUNC('day', NOW())
      ),

      transaction_data AS (
        SELECT
          t.partner_id AS merchant_id,
          t.member_id,
          COUNT(*) AS total_transaction_count,
          SUM(t.trx_amount) AS total_transaction_value,
          MAX(t.trx_date_time) AS last_transaction_date,

          SUM(
            CASE
              WHEN t.trx_status IN ('approved', 'settled')
              THEN t.trx_amount
              ELSE 0
            END
          ) AS total_transaction_value_approved,

          SUM(
            CASE
              WHEN t.trx_status IN ('approved', 'settled')
              THEN t.amount_invested
              ELSE 0
            END
          ) AS total_amount_invested_approved

        FROM aura_transactions_master t

        INNER JOIN prev_day_merchant_member p
          ON p.merchant_id = t.partner_id
          AND p.member_id = t.member_id

        WHERE t.trx_source_id NOT IN ('EMILY', 'TEST')

        GROUP BY
          t.partner_id,
          t.member_id
      ),

      affected_members AS (
        SELECT DISTINCT member_id
        FROM prev_day_merchant_member
      ),

      charity_data AS (
        SELECT DISTINCT ON (ce.member_id)
          ce.member_id,
          cm.charity_name,
          ce.charity_selection_date_time AS latest_charity_date

        FROM aura_charity_selection_event ce

        INNER JOIN affected_members am
          ON am.member_id = ce.member_id

        LEFT JOIN aura_charity_master cm
          ON cm.charity_id = ce.charity_id

        ORDER BY
          ce.member_id,
          ce.charity_selection_date_time DESC
      )

      SELECT
        td.merchant_id,
        td.member_id,
        c.referrer_id,
        rtrim(btrim(ap.table_prefix), '_') AS merchant_prefix,

        COALESCE(td.total_transaction_count, 0)
          AS total_transaction_count,

        COALESCE(td.total_transaction_value, 0)
          AS total_transaction_value,

        td.last_transaction_date,
        cd.charity_name AS current_charity,

        COALESCE(td.total_transaction_value_approved, 0)
          AS total_transaction_value_approved,

        COALESCE(td.total_amount_invested_approved, 0)
          AS total_amount_invested_approved

      FROM transaction_data td

      INNER JOIN aura_customer c
        ON c.member_id = td.member_id

      INNER JOIN aura_partner ap
        ON ap.partner_id = td.merchant_id

      LEFT JOIN charity_data cd
        ON cd.member_id = td.member_id

      WHERE c.is_active = TRUE
        AND c.is_klaviyo >= 1
        AND ap.active = 1
        AND NULLIF(rtrim(btrim(ap.table_prefix), '_'), '') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM aura_klaviyo_master ak
          WHERE ak.partner_id = td.merchant_id
            AND NULLIF(btrim(ak.api_url), '') IS NOT NULL
            AND NULLIF(btrim(ak.api_key), '') IS NOT NULL
            AND NULLIF(btrim(ak.revision), '') IS NOT NULL
        )
    `;

    const { rows: merchantMembers } = await client.query(query);



    console.log(
      `Found ${merchantMembers.length} merchant-member records`
    );

for (const record of merchantMembers) {
  try {
    const headers = { "Content-Type": "application/json" };
    if (process.env.MERCHANT_API_TOKEN) {
      headers.Authorization = `Bearer ${process.env.MERCHANT_API_TOKEN}`;
    }
    const prefix = record.merchant_prefix;
    const properties = {
      [`${prefix}_total_transaction_count`]: record.total_transaction_count,
      [`${prefix}_total_transaction_value`]: record.total_transaction_value,
      [`${prefix}_total_transaction_value_approved`]: record.total_transaction_value_approved,
      [`${prefix}_total_amount_invested_approved`]: record.total_amount_invested_approved,
    };
    const response = await axios.patch(apiUrl, properties, {
      headers,
      params: { partner_id: record.merchant_id, member_id: record.member_id },
      timeout: 30000,
    });
    successCount++;
    console.log("Merchant summary sent", {
      merchant_id: record.merchant_id,
      member_id: record.member_id,
      status: response.status,
    });
  } catch (error) {
    failureCount++;
    console.error("Merchant summary request failed", {
      merchant_id: record.merchant_id,
      member_id: record.member_id,
      message: error.message,
      status: error.response?.status,
    });
    try {
      await client.query(
        `INSERT INTO merchant_summary_logs
          (merchant_id, member_id, status, message, error_details)
         VALUES ($1, $2, $3, $4, $5)`,
        [record.merchant_id, record.member_id, "ERROR",
         "Failed to send merchant summary", error.message]
      );
    } catch (logError) {
      console.error("Could not write merchant summary log", {
        message: logError.message,
      });
    }
  }
}





    return {
      statusCode: failureCount > 0 ? 207 : 200,
      body: JSON.stringify({ status: failureCount > 0 ? 0 : 1, total: merchantMembers.length, successCount, failureCount }),
    };
  } catch (error) {
    console.error("merchantUpdateProfileCron failed", { message: error.message });
    return {
      statusCode: 500,
      body: JSON.stringify({ status: 0, message: "Error processing merchant profiles" }),
    };
  } finally {
    if (client) client.release();
  }
};

if (require.main === module) {
  exports.handler().then(console.log).catch(console.error).finally(() => pool.end());
}





