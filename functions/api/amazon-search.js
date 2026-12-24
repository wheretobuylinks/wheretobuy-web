// Cloudflare Pages Function: protected Amazon Creators API search.
// All credentials and the admin gate are read from Cloudflare environment secrets.
const SITE_ORIGIN = "https://wheretobuy-web.pages.dev";
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": SITE_ORIGIN,
      "vary": "Origin"
    }
  });

export async function onRequestPost({ request, env }) {
  if (request.headers.get("Origin") !== SITE_ORIGIN) {
    return json({ error: "Origin not allowed." }, 403);
  }
  if (!env.ADMIN_PASSWORD || request.headers.get("x-admin-password") !== env.ADMIN_PASSWORD) {
    return json({ error: "Ingresá la clave del panel para buscar productos." }, 401);
  }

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
  if (!keywords) return json({ error: "Ingresá el nombre de un producto." }, 400);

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
      const tokenError = await tokenResponse.json().catch(() => ({}));
      return json({
        error: "Amazon rechazó la autenticación.",
        amazonStatus: tokenResponse.status,
        amazonCode: typeof tokenError.error === "string" ? tokenError.error.slice(0, 100) : "",
        amazonMessage: typeof tokenError.error_description === "string"
          ? tokenError.error_description.slice(0, 500)
          : typeof tokenError.message === "string" ? tokenError.message.slice(0, 500) : ""
      }, 502);
    }
    const tokenData = await tokenResponse.json();
    if (!tokenData.access_token) {
      return json({ error: "Amazon no devolvió un token de acceso." }, 502);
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

    const responseText = await apiResponse.text();
    let responseData = {};
    try { responseData = JSON.parse(responseText); } catch {}
    if (!apiResponse.ok) {
      const firstError = Array.isArray(responseData?.errors) ? responseData.errors[0] : null;
      const amazonCode = typeof firstError?.code === "string" ? firstError.code.slice(0, 100)
        : typeof responseData?.code === "string" ? responseData.code.slice(0, 100) : "";
      const amazonMessage = typeof firstError?.message === "string" ? firstError.message.slice(0, 500)
        : typeof responseData?.message === "string" ? responseData.message.slice(0, 500)
        : responseText.slice(0, 500);
      return json({
        error: apiResponse.status === 401 || apiResponse.status === 403
          ? "Amazon rechazó la solicitud."
          : apiResponse.status === 429
            ? "Amazon alcanzó el límite de búsquedas. Probá nuevamente en un momento."
            : "Amazon no pudo completar la búsqueda.",
        amazonStatus: apiResponse.status,
        amazonCode,
        amazonMessage,
        amazonRequestId: apiResponse.headers.get("x-amzn-requestid") || apiResponse.headers.get("x-amz-request-id") || ""
      }, 502);
    }
    const items = (responseData?.searchResult?.items || []).map((item) => {
      const asin = item?.asin || "";
      const title = item?.itemInfo?.title?.displayValue || "";
      const image = item?.images?.primary?.large?.url || "";
      const listing = item?.offersV2?.listings?.[0] || {};
      const price = listing?.price?.money?.displayAmount || "";
      const availability = listing?.availability?.message || "";
      const url = item?.detailPageURL || (asin
        ? "https://www.amazon.com/dp/" + encodeURIComponent(asin) + "?tag=" + encodeURIComponent(env.AMAZON_ASSOCIATE_TAG)
        : "");
      return { asin, title, image, price, availability, url };
    });
    return json({
      items,
      totalResultCount: responseData?.searchResult?.totalResultCount || items.length
    });
  } catch {
    return json({ error: "No se pudo conectar con Amazon. Intentá nuevamente." }, 502);
  }
}
