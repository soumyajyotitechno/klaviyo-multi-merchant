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

      LEFT JOIN charity_data cd
        ON cd.member_id = td.member_id

      WHERE c.is_active = TRUE
    `;

    const { rows: merchantMembers } = await client.query(query);



    console.log(
      `Found ${merchantMembers.length} merchant-member records`
    );

for (const record of merchantMembers) {
  try {
    const upsertQuery = `
      INSERT INTO merchant_member_summary (
        merchant_id,
        member_id,
        referrer_id,
        total_transaction_count,
        total_transaction_value,
        last_transaction_date,
        current_charity,
        total_transaction_value_approved,
        total_amount_invested_approved
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)

      ON CONFLICT (merchant_id, member_id)
      DO UPDATE SET
        referrer_id = EXCLUDED.referrer_id,
        total_transaction_count = EXCLUDED.total_transaction_count,
        total_transaction_value = EXCLUDED.total_transaction_value,
        last_transaction_date = EXCLUDED.last_transaction_date,
        current_charity = EXCLUDED.current_charity,
        total_transaction_value_approved =
          EXCLUDED.total_transaction_value_approved,
        total_amount_invested_approved =
          EXCLUDED.total_amount_invested_approved,
        updated_at = NOW()
    `;

    const values = [
      record.merchant_id,
      record.member_id,
      record.referrer_id,
      record.total_transaction_count,
      record.total_transaction_value,
      record.last_transaction_date,
      record.current_charity,
      record.total_transaction_value_approved,
      record.total_amount_invested_approved,
    ];

    await client.query(upsertQuery, values);
    successCount++;

    console.log("Merchant summary saved", {
      merchant_id: record.merchant_id,
      member_id: record.member_id,
    });
  } catch (error) {
    failureCount++;

    console.error("Merchant summary save failed", {
      merchant_id: record.merchant_id,
      member_id: record.member_id,
      message: error.message,
    });

    // Try to record the failure, then continue with the next record.
    try {
      await client.query(
        `INSERT INTO merchant_summary_logs
          (merchant_id, member_id, status, message, error_details)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          record.merchant_id,
          record.member_id,
          "ERROR",
          "Failed to save merchant summary",
          error.message,
        ]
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


