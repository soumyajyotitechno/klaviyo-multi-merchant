                          
             
                          

const axios = require('axios');
const { Pool } = require('pg');
//require('dotenv').config()


const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.HOST,
  database: process.env.DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.PORT,
});

exports.handler=async()=>{
    const client = await pool.connect();
    let response={}
    console.log("working inside klaviyoUpdateProfileCron")
    //return false
  try {
        const cq=`
               WITH prev_day_member as (
                SELECT  member_id
                                    
                                FROM 
                                    aura_transactions_master
                                WHERE 
                                    trx_source_id NOT IN ('EMILY', 'TEST')
                                and member_id is not null
                        and created_at between 
                        DATE_TRUNC('day', NOW() - INTERVAL '1 day')
                        and 
                        DATE_TRUNC('day',NOW())
                                GROUP BY 
                                    member_id
            
            ),
            
            
            transaction_data AS (
                                SELECT 
                                    m.member_id,
                                    COUNT(*) AS total_transaction_count,
                                    SUM(m.trx_amount) AS total_transaction_value,
                                    MAX(m.trx_date_time) AS last_transaction_date
                                FROM 
                                    aura_transactions_master m 						
                                WHERE 
                                    m.trx_source_id NOT IN ('EMILY', 'TEST')
                                and m.member_id in (select member_id from prev_day_member)				
                                GROUP BY 
                                    m.member_id
                            ),     
                    
                            charity_data AS (
                                SELECT DISTINCT ON (ce.member_id) 
                                    ce.member_id,
                                    cm.charity_name,
                                    ce.charity_selection_date_time AS latest_charity_date
                                FROM 
                                    aura_charity_selection_event ce
                                LEFT JOIN 
                                    aura_charity_master cm 
                                    ON ce.charity_id = cm.charity_id
                        where  ce.member_id in (select member_id from prev_day_member)		
                                ORDER BY 
                                    ce.member_id, ce.charity_selection_date_time DESC
                            )
            
            
            
            
                            SELECT 
                                c.member_id,
                                c.referrer_id,
                                COALESCE(td.total_transaction_count, 0) AS total_transaction_count,
                                COALESCE(td.total_transaction_value, 0) AS total_transaction_value,
                                td.last_transaction_date,
                                cd.charity_name AS current_charity                                
                            FROM 
                                transaction_data td  
                                left join aura_customer c on c.member_id=td.member_id
                            LEFT JOIN 
                                charity_data cd 
                                ON cd.member_id = td.member_id         
                            WHERE 
                                c.is_active = TRUE 
                                and c.is_klaviyo=1  				
                        GROUP BY 
                                c.member_id, c.referrer_id, td.total_transaction_count, 
                                td.total_transaction_value, td.last_transaction_date, cd.charity_name, 
                                cd.latest_charity_date
		
				
        `
        const {rows : customer} = await client.query(cq);
      
        //return false
        for(let x of customer)
        {

            try {
             

                let data = JSON.stringify(x);
                
                let config = {
                    method: 'post',
                    maxBodyLength: Infinity,
                    url:`https://qvkwdnmxjd.execute-api.ap-southeast-2.amazonaws.com/v1/profile-update/${x.member_id}`,
                    headers: { 
                    'Content-Type': 'application/json'
                    },
                    data : data
                };  
                
                const response = await axios.request(config);
                const klaviyoResult = response.data; // `response.data` is already a JSON object

                if (klaviyoResult) 
                {                    
                    console.log("klaviyoUpdateProfileCron:", klaviyoResult);
                }
           
            } 
            catch (e) 
            {
                console.log(e)      
                await createLog({ status: 500, msg: `ERROR[klaviyoUpdateProfileCron]:error inside loop ${JSON.stringify(x)}` });
                   
            }

        }
    
        response = {
            statusCode : 200,
            body : JSON.stringify({status :1, message :'success'})
        }

  } catch (e) {
    console.error(e)  
    await createLog({ status: 500, message: `ERROR[klaviyoUpdateProfileCron]: ${JSON.stringify(e)}` });
    response = {
        statusCode : 500,
        body : JSON.stringify({status : 0, message :'error'})
    }
  }
  console.log('cron is completed');
  return response
}
const createLog = async (obj) => {
    const client = await pool.connect();
    try {
          
      
          const api_url = 'referralApp';
          const amzn_trace_id =''
          const request_id =  ''
          const { status, msg ,ip } = obj
          let q = `INSERT INTO klaviyo_logs(
                  api_url, status, msg, ip)
                  VALUES ( $1, $2, $3, $4);`
          const values = [
            api_url,
            status+"" || 'error',
            msg + ``,
            ip || null
          ]
        const result = await client.query(q, values);
        console.log('Log is created');
     
    } catch (error) {
        console.error('Error creating log:', error);
  
    } finally {
        // Ensure the client is released back to the pool
         client.release();
    }
  };
(async()=>{
    this.handler()
})()

