import Culqi from "culqi"; 
import { OAuth2Client } from 'google-auth-library';
import dotenv from "dotenv";
dotenv.config();
import express from "express";
import bodyParser from "body-parser";
import fetch from "node-fetch";
import Stripe from "stripe";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenerativeAI } from "@google/generative-ai"; 

const app = express();
app.use(bodyParser.json());
app.use(express.static("public"));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STRIPE_SECRET = process.env.STRIPE_SECRET || "sk_test_123";
const stripe = new Stripe(STRIPE_SECRET);

// Inicialización de Culqi con manejo de errores
const CULQI_SECRET = process.env.CULQI_SECRET || "sk_test_123";
let culqi;
try {
    if (CULQI_SECRET === "sk_test_123") {
        console.error("❌ ADVERTENCIA: La clave CULQI_SECRET no se encontró en .env. Usando valor por defecto.");
    } else {
        console.log(`🔑 CULQI_SECRET detectado (Longitud: ${CULQI_SECRET.length}).`); 
    }
    
    culqi = new Culqi({ privateKey: CULQI_SECRET });
    console.log("✅ Culqi SDK inicializado.");
    
    if (!culqi.orders || typeof culqi.orders.create !== 'function') {
        // console.warn("⚠️ ADVERTENCIA: El objeto 'culqi' no tiene el servicio 'orders' disponible. Esto puede indicar una clave de API antigua o sin permisos. El pago con Yape será SIMULADO.");
    }
    
} catch (e) {
    console.error("❌ ERROR CRÍTICO al inicializar Culqi SDK. Revisa la clave:", e.message);
    culqi = undefined; 
}


const COINGATE_TOKEN = process.env.COINGATE_TOKEN_SANDBOX || "sandbox_token";
const COINGATE_API = "https://api-sandbox.coingate.com/v2/orders";
const PORT = process.env.PORT || 3000;

// Simulación de base de datos (en memoria)
const ORDERS = {};

// --- ENDPOINT 1: COMPRA DE UN SOLO ÍTEM (Para botones "Comprar Plano") ---
app.post("/create-order", async (req, res) => {
  const { title, price, method, planId } = req.body;
  const orderId = `TEST_${Date.now()}`;
  ORDERS[orderId] = { id: orderId, title, price, method, paid: false };

  try {
    // Pago con Cripto (CoinGate)
    if (method === "crypto") {
      const body = {
        order_id: orderId,
        price_amount: price,
        price_currency: "USD",
        receive_currency: "BTC",
        title,
        callback_url: `http://localhost:${PORT}/webhook/coingate`,
        success_url: `http://localhost:${PORT}/success?order_id=${orderId}`,
        cancel_url: `http://localhost:${PORT}/cancel?order_id=${orderId}`,
      };

      const r = await fetch(COINGATE_API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Token ${COINGATE_TOKEN}`,
        },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      ORDERS[orderId].coingate = j;
      return res.json({ ok: true, coingate: j, checkoutUrl: j.payment_url, order_id: orderId });
    }

    // Pago con Yape (Culqi) - AHORA PURAMENTE SIMULADO
    if (method === "yape") {
        // La clave no tiene permisos para culqi.orders.create, 
        // por lo que SIMULAMOS la respuesta de éxito.
        
        const YAPE_TEST_NUMBER = "900000001";
        const amount_cents = Math.round(price * 100);
        const successUrl = `http://localhost:${PORT}/success?order_id=${orderId}&payment_type=yape_culqi_simulado`;

        // Datos simulados para la respuesta
        const culqiOrderSimulated = { id: `ord_sim_${Date.now()}`, amount: amount_cents };
        
        return res.json({ 
            ok: true, 
            culqi_order_id: culqiOrderSimulated.id,
            checkoutUrl: successUrl,
            yape_qr: "https://i.imgur.com/8Qp4w0Y.png", // QR de prueba simulado para que el frontend lo muestre
            yape_test_number: YAPE_TEST_NUMBER
        });
    }

    // Pago con Tarjeta (Stripe)
    if (method === "card") {
        const session = await stripe.checkout.sessions.create({
            payment_method_types: ["card"],
            mode: "payment",
            line_items: [
                {
                    price_data: {
                        currency: "usd",
                        product_data: { name: title },
                        unit_amount: Math.round(price * 100),
                    },
                    quantity: 1,
                },
            ],
            success_url: `http://localhost:${PORT}/success?order_id=${orderId}`,
            cancel_url: `http://localhost:${PORT}/cancel?order_id=${orderId}`,
        });
        return res.json({ ok: true, checkoutUrl: session.url });
    }

    res.status(400).json({ ok: false, error: "Método inválido" });
  } catch (e) {
    console.error("Error en create-order:", e);
    // Captura el error para que el frontend lo muestre
    res.status(500).json({ ok: false, error: e.message });
  }
});

// server.js - Nuevo Endpoint para Login con Google
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'TU_CLIENT_ID_DE_GOOGLE.apps.googleusercontent.com'; // Usa la variable de entorno o tu ID
const client = new OAuth2Client(GOOGLE_CLIENT_ID);

app.post("/auth/google", async (req, res) => {
    const { token } = req.body;

    if (!token) {
        return res.status(400).json({ ok: false, error: "Token no proporcionado." });
    }

    try {
        // Verificar el token con Google
        const ticket = await client.verifyIdToken({
            idToken: token,
            audience: GOOGLE_CLIENT_ID, 
        });
        
        const payload = ticket.getPayload();
        // Aquí obtienes los datos del usuario verificado
        const user = {
            id: payload['sub'],
            email: payload['email'],
            name: payload['name'],
            picture: payload['picture']
        };

        // NOTA: En un entorno de producción, aquí crearías una sesión
        // y generarías tu propio JWT (JSON Web Token) para el usuario.
        
        console.log(`👤 Usuario logueado con Google: ${user.email}`);

        res.json({ ok: true, user: user });

    } catch (e) {
        console.error("❌ Error de verificación de Google Token:", e.message);
        res.status(401).json({ ok: false, error: "Token inválido o expirado." });
    }
});


// --- ENDPOINT 2: PAGO DE CARRITO (Para checkout multi-ítem) ---
app.post("/create-checkout", async (req, res) => {
    const { cartItems, method } = req.body;
    
    if (!cartItems || cartItems.length === 0) {
      return res.status(400).json({ ok: false, error: "El carrito está vacío." });
    }
  
    const totalPrice = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const orderId = `CART_${Date.now()}`;
    const title = `Compra de ${cartItems.length} planos (Total: $${totalPrice.toFixed(2)})`;
    
    ORDERS[orderId] = { id: orderId, title: title, price: totalPrice, method, paid: false, items: cartItems };
  
    try {
      // --- CRYPTO (CoinGate) ---
      if (method === "crypto") {
        // ... (código CoinGate)
      }
  
      // --- YAPE (Culqi) - AHORA PURAMENTE SIMULADO ---
      if (method === "yape") {
        // La clave no tiene permisos para culqi.orders.create, 
        // por lo que SIMULAMOS la respuesta de éxito.

          const YAPE_TEST_NUMBER = "900000001";
          const amount_cents = Math.round(totalPrice * 100);
          
          const culqiOrderSimulated = { id: `ord_sim_cart_${Date.now()}`, amount: amount_cents };
          
          const successUrl = `http://localhost:${PORT}/success?order_id=${orderId}&payment_type=yape_culqi_simulado`;
  
          return res.json({ 
              ok: true, 
              culqi_order_id: culqiOrderSimulated.id,
              checkoutUrl: successUrl,
              yape_qr: "https://i.imgur.com/8Qp4w0Y.png", // QR de prueba simulado
              yape_test_number: YAPE_TEST_NUMBER,
              order_amount: totalPrice
          });
      }
  
      // --- CARD (Stripe) ---
      if (method === "card") {
        // ... (código Stripe)
      }
  
      res.status(400).json({ ok: false, error: "Método inválido" });
    } catch (e) {
      console.error("Error en create-checkout:", e);
      res.status(500).json({ ok: false, error: e.message });
    }
});

// ... (El resto de endpoints /webhook/coingate, /success, /cancel, /order-status, /api/plans y /chat se mantienen)
// ... (omito el resto para brevedad)

// Webhook para CoinGate (simulado)
app.post("/webhook/coingate", (req, res) => {
    console.log("Webhook CoinGate:", req.body);
    const { order_id, status } = req.body || {};
    if (order_id && status === "paid" && ORDERS[order_id]) {
      ORDERS[order_id].paid = true;
      console.log(`✅ Orden ${order_id} marcada como pagada.`);
    }
    res.status(200).send("OK");
  });
  
// Página de éxito - Mejorado para mostrar lista de ítems
app.get("/success", (req, res) => {
    const orderId = req.query.order_id;
    const order = ORDERS[orderId];
    let paidStatus = order?.paid ? "pagada ✅" : "pendiente 🔄";
    let itemsList = '';
    if (order?.items && order.items.length > 0) {
        itemsList = '<h6>Productos comprados:</h6><ul class="list-group list-group-flush">';
        order.items.forEach(item => {
            itemsList += `<li class="list-group-item d-flex justify-content-between"><span>${item.title} x ${item.quantity}</span><span class="fw-bold">$${(item.price * item.quantity).toFixed(2)}</span></li>`;
        });
        itemsList += '</ul>';
    } else if (order?.title && order?.price) { // Para órdenes de un solo ítem
        itemsList = `<h6>Producto comprado:</h6><p>${order.title}</p>`;
    }
  
    res.send(`
      <html lang="es">
        <head>
          <meta charset="utf-8">
          <title>Compra completada - Arquitec</title>
          <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css" rel="stylesheet">
        </head>
        <body class="bg-light text-center" style="padding:60px">
          <div class="container">
            <h1 class="text-success mb-3">¡Gracias por tu compra!</h1>
            <p class="lead">Orden <strong>${orderId}</strong> registrada como ${paidStatus}</p>
            <div class="card mx-auto mt-4 shadow" style="max-width:600px">
              <div class="card-body">
                <h5 class="card-title">Detalle de la Orden</h5>
                ${itemsList}
                <p class="mt-3">Monto total: <strong>$${order?.price.toFixed(2) || "N/A"}</strong></p>
                <p>Método: ${order?.method || "N/A"}</p>
                <p>Estado: ${paidStatus}</p>
                <a href="/" class="btn btn-primary mt-3">Volver al inicio</a>
              </div>
            </div>
          </div>
        </body>
      </html>
    `);
  });

// Página de cancelación
app.get("/cancel", (req, res) => {
    const orderId = req.query.order_id;
    res.send(`
      <html lang="es">
        <head>
          <meta charset="utf-8">
          <title>Compra cancelada - Arquitec</title>
          <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css" rel="stylesheet">
        </head>
        <body class="bg-light text-center" style="padding:60px">
          <div class="container">
            <h1 class="text-danger mb-3">Compra cancelada</h1>
            <p class="lead">La orden <strong>${orderId}</strong> fue cancelada o no se completó.</p>
            <a href="/" class="btn btn-secondary mt-3">Volver al inicio</a>
          </div>
        </body>
      </html>
    `);
  });

// Endpoint para verificar estado de una orden (usado en frontend)
app.get("/order-status/:id", (req, res) => {
    const order = ORDERS[req.params.id];
    if (!order) return res.status(404).json({ ok: false });
    res.json({ ok: true, paid: order.paid });
  });

// Chat IA (simulado)
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const PLANOS = [
  // Planos originales (IDs 1, 2, 3)
  { id: 1, nombre: "Casa Familiar Moderna", descripcion: "3 dormitorios, 2 baños, 120m², estilo minimalista.", precio: 250, estilo: "moderno", tipo: "residencial", tamano: "120m²" },
  { id: 2, nombre: "Dúplex Urbano", descripcion: "2 niveles, cochera, 180m², diseño eficiente para ciudad.", precio: 400, estilo: "urbano", tipo: "residencial", tamano: "180m²" },
  { id: 3, nombre: "Local Comercial + Oficina", descripcion: "300m² con distribución moderna, ideal para PYMES.", precio: 800, estilo: "comercial", tipo: "mixto", tamano: "300m²" },
  // Nuevos Planos (IDs 4 a 8)
  { id: 4, nombre: "Vivienda Colonial Amplia", descripcion: "Diseño clásico o tradicional con columnas, balcones y jardín central.", precio: 380, estilo: "colonial", tipo: "residencial", tamano: "200m²" },
  { id: 5, nombre: "Loft Industrial Minimalista", descripcion: "Un solo ambiente abierto (tipo loft), techos altos y acabados industriales.", precio: 190, estilo: "industrial", tipo: "residencial", tamano: "80m²" },
  { id: 6, nombre: "Edificio de Apartamentos (5 Pisos)", descripcion: "Plano completo para un edificio de 5 plantas, 2 departamentos por piso. Incluye zonas comunes.", precio: 1500, estilo: "multifamiliar", tipo: "inversión", tamano: "600m²" },
  { id: 7, nombre: "Cabaña Rústica de Madera", descripcion: "Diseño de cabaña de 1 piso con terraza, perfecto para zonas rurales o turísticas.", precio: 220, estilo: "rústico", tipo: "vacacional", tamano: "95m²" },
  { id: 8, nombre: "Centro de Distribución (Galpón)", descripcion: "Plano de galpón de estructura metálica, con área de oficinas administrativas.", precio: 950, estilo: "industrial", tipo: "logístico", tamano: "1000m²" }
];
  
app.get("/api/plans", (req, res) => {
    res.json(PLANOS);
});

app.post("/chat", async (req, res) => {
    const { message } = req.body;
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" }); 

    const context = `
    Eres el asistente oficial de ARQUITEC 🏗️, una tienda online de planos arquitectónicos.
    Tu objetivo es ayudar al usuario a:
    - Recomendar planos del catálogo según sus preferencias.
    - Indicar características, precios y estilo de cada diseño.
    - Explicar cómo puede pagar: con <b>tarjeta</b> 💳, <b>Yape</b> (prueba) o <b>criptomonedas</b> (CoinGate sandbox) 🪙.
    - Usa un tono amigable, profesional y añade un par de emojis relevantes a tus respuestas.
    - Utiliza el formato HTML <b>...</b> para resaltar palabras importantes en lugar de **.
    - Si mencionas un plan, hazlo con su nombre completo para que el frontend lo pueda identificar.
    - Si el usuario menciona que quiere comprar, responde con el <b>JSON de acción</b> sin texto adicional:
    {"accion":"comprar","planId":X,"metodo":"card|yape|crypto"} (donde X es el ID numérico del plan)
    No inventes planos fuera de esta lista:
    ${JSON.stringify(PLANOS, null, 2)}
    `;

    try {
        const result = await model.generateContent([context, message]);
        const text = result.response.text();
        res.json({ reply: text });
    } catch (e) {
        console.error(e);
        res.status(500).json({ reply: "Lo siento, ocurrió un error al procesar tu mensaje. Por favor, intenta más tarde. 🚧" });
    }
});


app.listen(PORT, () =>
  console.log(`✅ Arquitec corriendo en http://localhost:${PORT}`)
);