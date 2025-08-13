import axios from 'axios';
import qs from 'qs';

const clientId = process.env.QB_CLIENT_ID!;
const clientSecret = process.env.QB_CLIENT_SECRET!;
const redirectUri = process.env.QB_REDIRECT_URI!;

let accessToken = '';
let realmId = '';

export const getAuthUrl = () => {
    return `https://appcenter.intuit.com/connect/oauth2?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=code&scope=com.intuit.quickbooks.accounting&state=12345`;
};

export const handleAuthCallback = async (code: string, rId: string) => {
    realmId = rId;
    const tokenUrl = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const response = await axios.post(tokenUrl, qs.stringify({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
    }), {
        headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
        },
    });
    accessToken = response.data.access_token;
    return true;
};

export const createInvoice = async (invoiceData: any) => {
    if (!accessToken || !realmId) throw new Error('Not authorized');
    const url = `https://sandbox-quickbooks.api.intuit.com/v3/company/${realmId}/invoice`;
    const response = await axios.post(url, invoiceData, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
        },
    });
    return response.data;
};
