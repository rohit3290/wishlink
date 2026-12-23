/**
 * Secure Admin Setup CLI for WishLink
 *
 * Usage (interactive):
 *   npm run create-admin
 *
 * Usage (non-interactive via environment variables):
 *   ADMIN_NAME="Rohit Admin" ADMIN_EMAIL="admin@gmail.com" ADMIN_PASSWORD="StrongPassword123" npm run create-admin
 */

const readline = require("readline");
const otpSender = require("./otpSender"); // loads .env if present
const auth = require("./auth");

void otpSender;

function ask(rl, promptText) {
    return new Promise(resolve => rl.question(promptText, answer => resolve(answer.trim())));
}

async function main() {
    let name = process.env.ADMIN_NAME || "";
    let identifier = process.env.ADMIN_EMAIL || process.env.ADMIN_PHONE || "";
    let password = process.env.ADMIN_PASSWORD || "";

    if (!identifier || !password) {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
        console.log("\n=== WishLink Secure Admin Setup ===\n");
        if (!name) name = (await ask(rl, "Admin Full Name [WishLink Admin]: ")) || "WishLink Admin";
        if (!identifier) identifier = await ask(rl, "Admin Email or Mobile Number: ");
        if (!password) password = await ask(rl, "Admin Password (min 8 chars): ");
        rl.close();
    }

    const result = auth.createAdminAccount({ name, identifier, password });
    console.log(
        `\nSuccess! Admin account ${result.action}:\n` +
        `  ID:    ${result.user.id}\n` +
        `  Name:  ${result.user.name}\n` +
        `  Login: ${result.user.email || result.user.phone}\n` +
        `  Role:  ${result.user.role}\n`
    );
}

main().catch(err => {
    console.error("\nFailed to create admin:", err.message || err);
    process.exit(1);
});
