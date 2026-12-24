// Cloudflare Pages Function: secure Amazon Creators API search.
// Credentials are read only from Cloudflare environment secrets.
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

export async function onRequestPost({ request, env }) {
  const required = [
    "AMAZON_CREDENTIAL_ID",
    "AMAZON_CREDENTIAL_SECRET",
    "AMAZON_API_VERSION",
    "AMAZON_ASSOCIATE_TAG"
  ];
  if (required.some((key) => !env[key])) {
    return json({ error: "Amazon API secrets are not configured in this deployment." }, 503);
  }
  if (env.AMAZON_API_VERSION !== "3.1") {
    return json({ error: "Unsupported Amazon credential version." }, 503);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "A JSON request body is required." }, 400);
  }
  const keywords = typeof input?.keywords === "string" ? input.keywords.trim().slice(0, 120) : "";
  if (!keywords) return json({ error: "Enter a product name to search." }, 400);

  try {
    const tokenResponse = await fetch("https://api.amazon.com/auth/o2/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: env.AMAZON_CREDENTIAL_ID,
        client_secret: env.AMAZON_CREDENTIAL_SECRET,
        scope: "creatorsapi::default"
      })
    });

    if (!tokenResponse.ok) {
      // Do not return upstream response bodies: they may contain sensitive diagnostics.
      return json({ error: "Amazon authentication failed. Check the credential ID, secret and version in Cloudflare." }, 502);
    }
    const tokenData = await tokenResponse.json();
    if (!tokenData.access_token) {
      return json({ error: "Amazon did not return an access token." }, 502);
    }

    const apiResponse = await fetch("https://creatorsapi.amazon/catalog/v1/searchItems", {
      method: "POST",
      headers: {
        "authorization": `Bearer ${tokenData.access_token}`,
        "content-type": "application/json; charset=utf-8",
        "accept": "application/json",
        "x-marketplace": "www.amazon.com"
      },
      body: JSON.stringify({
        keywords,
        partnerTag: env.AMAZON_ASSOCIATE_TAG,
        itemCount: 10,
        resources: [
          "images.primary.large",
          "itemInfo.title",
          "offersV2.listings.price",
          "offersV2.listings.availability"
        ]
      })
    });

    const responseData = await apiResponse.json().catch(() => ({}));
    if (!apiResponse.ok) {
      return json({
        error: apiResponse.status === 401 || apiResponse.status === 403
          ? "Amazon denied access. Check API permissions and marketplace eligibility."
          : apiResponse.status === 429
            ? "Amazon rate limit reached. Try again shortly."
            : "Amazon product search failed.",
        amazonStatus: apiResponse.status
      }, 502);
    }
    return json({ items: responseData?.searchResult?.items || [], totalResultCount: responseData?.searchResult?.totalResultCount || 0 });
  } catch {
    return json({ error: "Could not connect to Amazon. Please try again." }, 502);
  }
}
