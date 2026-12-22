const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

// Lightweight .env loader (no extra dependency required)
function loadEnvFile() {
    const envPath = path.join(__dirname, ".env");
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        if (key && process.env[key] === undefined) {
            process.env[key] = value;
        }
    }
}

loadEnvFile();

function isDemoOtpAllowed() {
    return process.env.DEMO_OTP !== "false";
}

function getDeliveryStatus() {
    const gmailConfigured = Boolean(
        process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD
    );
    let smsProvider = null;
    if (
        process.env.TWILIO_ACCOUNT_SID &&
        process.env.TWILIO_AUTH_TOKEN &&
        process.env.TWILIO_FROM_NUMBER
    ) {
        smsProvider = "twilio";
    } else if (process.env.FAST2SMS_API_KEY) {
        smsProvider = "fast2sms";
    }

    return {
        gmailConfigured,
        smsConfigured: Boolean(smsProvider),
        smsProvider,
        demoOtpAllowed: isDemoOtpAllowed()
    };
}

function getPurposeText(purpose) {
    if (purpose === "login") return "Sign In";
    if (purpose === "reset") return "Password Reset";
    return "Account Verification";
}

async function sendGmailOtp(toEmail, code, purpose) {
    const user = process.env.GMAIL_USER.trim();
    const pass = process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, "");
    const label = getPurposeText(purpose);

    const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user, pass }
    });

    const text = `Your WishLink ${label} OTP is: ${code}\n\nThis code expires in 5 minutes. If you did not request this, you can safely ignore this email.`;
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e3e5ef; border-radius: 12px; background: #ffffff;">
            <h2 style="color: #7561dc; margin: 0 0 8px;">♡ WishLink</h2>
            <p style="color: #25283b; font-size: 15px; margin: 0 0 18px;">Use this one-time code to complete your <strong>${label}</strong>:</p>
            <div style="background: #f3f0ff; border: 1px dashed #7561dc; border-radius: 10px; padding: 16px; text-align: center; margin-bottom: 18px;">
                <span style="font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #22243a; font-family: monospace;">${code}</span>
            </div>
            <p style="color: #6e7187; font-size: 13px; margin: 0;">This OTP expires in <strong>5 minutes</strong>. Never share this code with anyone.</p>
        </div>
    `;

    await transporter.sendMail({
        from: `"WishLink" <${user}>`,
        to: toEmail,
        subject: `${code} is your WishLink ${label} OTP`,
        text,
        html
    });
}

async function sendTwilioSms(toPhone, code, purpose) {
    const sid = process.env.TWILIO_ACCOUNT_SID.trim();
    const token = process.env.TWILIO_AUTH_TOKEN.trim();
    const from = process.env.TWILIO_FROM_NUMBER.trim();
    const label = getPurposeText(purpose);

    const body = new URLSearchParams({
        To: toPhone,
        From: from,
        Body: `Your WishLink ${label} OTP is ${code}. Valid for 5 minutes. Do not share it with anyone.`
    });

    const authHeader = Buffer.from(`${sid}:${token}`).toString("base64");
    const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
        {
            method: "POST",
            headers: {
                Authorization: `Basic ${authHeader}`,
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body
        }
    );

    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`Twilio SMS failed (${response.status}): ${text.slice(0, 140)}`);
    }
}

async function sendFast2Sms(toPhone, code) {
    const apiKey = process.env.FAST2SMS_API_KEY.trim();
    const digits = toPhone.replace(/\D/g, "");
    const number = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
    if (!/^\d{10}$/.test(number)) {
        throw new Error("Fast2SMS requires a valid 10-digit Indian mobile number.");
    }

    const response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
            authorization: apiKey,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            route: "otp",
            variables_values: code,
            numbers: number
        })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.return === false) {
        throw new Error(data.message || `Fast2SMS failed (${response.status})`);
    }
}

async function sendOtp({ channel, destination, code, purpose }) {
    const status = getDeliveryStatus();

    if (channel === "email") {
        if (status.gmailConfigured) {
            try {
                await sendGmailOtp(destination, code, purpose);
                console.log(`[WishLink OTP] Sent ${purpose} OTP via Gmail to ${destination}`);
                return { deliveredVia: "gmail", demoMode: false };
            } catch (err) {
                console.error("[WishLink OTP] Gmail delivery failed:", err.message || err);
                const error = new Error("Failed to send OTP via Gmail. Check GMAIL_USER and GMAIL_APP_PASSWORD in backend/.env.");
                error.status = 502;
                throw error;
            }
        }
    } else if (channel === "sms") {
        if (status.smsProvider === "twilio") {
            try {
                await sendTwilioSms(destination, code, purpose);
                console.log(`[WishLink OTP] Sent ${purpose} OTP via Twilio SMS to ${destination}`);
                return { deliveredVia: "twilio", demoMode: false };
            } catch (err) {
                console.error("[WishLink OTP] Twilio SMS failed:", err.message || err);
                const error = new Error("Failed to send SMS OTP via Twilio. Check Twilio credentials in backend/.env.");
                error.status = 502;
                throw error;
            }
        }
        if (status.smsProvider === "fast2sms") {
            try {
                await sendFast2Sms(destination, code);
                console.log(`[WishLink OTP] Sent ${purpose} OTP via Fast2SMS to ${destination}`);
                return { deliveredVia: "fast2sms", demoMode: false };
            } catch (err) {
                console.error("[WishLink OTP] Fast2SMS failed:", err.message || err);
                const error = new Error("Failed to send SMS OTP via Fast2SMS. Check FAST2SMS_API_KEY in backend/.env.");
                error.status = 502;
                throw error;
            }
        }
    }

    if (!status.demoOtpAllowed) {
        const error = new Error(
            channel === "sms"
                ? "SMS OTP provider is not configured in backend/.env."
                : "Gmail SMTP is not configured in backend/.env."
        );
        error.status = 503;
        throw error;
    }

    console.log(
        `[WishLink OTP] (DEMO ${channel.toUpperCase()}) ${purpose.toUpperCase()} code for ${destination}: ${code}`
    );
    return { deliveredVia: "demo", demoMode: true };
}

module.exports = {
    getDeliveryStatus,
    sendOtp,
    isDemoOtpAllowed
};
