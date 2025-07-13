const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

dotenv.config();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const app = express();
const port = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.zmvt0nb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        // Connect the client to the server	(optional starting in v4.7)
        await client.connect();

        const db = client.db("hostelease_user");
        const usersCollection = db.collection("users");

        app.post('/users', async (req, res) => {
            const user = req.body;
            console.log("New user:", user);
            const result = await usersCollection.insertOne(user);
            res.send(result);
        });

        app.post('/create-payment-intent', async (req, res) => {
            try {
                const { amount } = req.body;
                if (!amount) {
                    return res.status(400).send({ error: "Amount is required" });
                }
                const paymentIntent = await stripe.paymentIntents.create({
                    amount: Math.round(amount * 100),
                    currency: 'usd',
                    payment_method_types: ['card'],
                });
                res.send({ clientSecret: paymentIntent.client_secret });
            } catch (error) {
                console.error("Payment Intent Error:", error);
                res.status(500).send({ error: error.message });
            }
        });

        app.post('/payments', async (req, res) => {
            const { userEmail, package, amount, transactionId } = req.body;
            await client.db("hostelease_user").collection("payments").insertOne({
                userEmail, package, amount, transactionId, date: new Date()
            });

            await client.db("hostelease_user").collection("users").updateOne(
                { email: userEmail },
                { $set: { badge: package } },
                { upsert: true }
            );
            res.send({ message: "Payment recorded & badge updated." });
        });

        app.post('/meals', async (req, res) => {
            try {
                const meal = req.body;
                await client.db("hostelease_user").collection("meals").insertOne(meal);
                res.send({ success: true, message: "Meal added successfully" });
            } catch (err) {
                console.error("Error adding meal:", err);
                res.status(500).send({ success: false, message: "Failed to add meal" });
            }
        });

        app.post('/meal-requests', async (req, res) => {
            const request = req.body;
            const result = await client.db("hostelease_user").collection("meal_requests").insertOne(request);
            res.send(result);
        });

        app.post('/reviews', async (req, res) => {
            const review = req.body;
            const result = await client.db("hostelease_user").collection("reviews").insertOne(review);
            res.send(result);
        });

        app.get('/users', async (req, res) => {
            const search = req.query.search || "";
            const query = {
                $or: [
                    { name: { $regex: search, $options: 'i' } },
                    { email: { $regex: search, $options: 'i' } }
                ]
            };
            const users = await usersCollection.find(query).toArray();
            res.send(users);
        });

        app.get('/users/:email', async (req, res) => {
            const email = req.params.email;
            const user = await usersCollection.findOne({ email });
            res.send(user || {});
        });

        app.get('/meals', async (req, res) => {
            const category = req.query.category;
            const query = category && category !== 'All' ? { category } : {};
            const meals = await client.db("hostelease_user").collection("meals").find(query).limit(9).toArray();
            res.send(meals);
        });

        app.get('/meals/:id', async (req, res) => {
            const id = req.params.id;
            const meal = await client.db("hostelease_user").collection("meals").findOne({ _id: new ObjectId(id) });
            res.send(meal);
        });

        app.get('/reviews/:mealId', async (req, res) => {
            const mealId = req.params.mealId;
            const reviews = await client.db("hostelease_user").collection("reviews").find({ mealId }).toArray();
            res.send(reviews);
        });

        app.patch('/users/admin/:id', async (req, res) => {
            const id = req.params.id;
            const filter = { _id: new ObjectId(id) };
            const update = { $set: { role: 'admin' } };
            const result = await usersCollection.updateOne(filter, update);
            if (result.modifiedCount > 0) {
                res.send({ success: true, message: "User promoted to admin." });
            } else {
                res.send({ success: false, message: "No changes made. User may already be admin." });
            }
        });

        app.patch('/meals/like/:id', async (req, res) => {
            const id = req.params.id;
            const email = req.body.email;
            const mealsCollection = client.db("hostelease_user").collection("meals");

            const meal = await mealsCollection.findOne({ _id: new ObjectId(id) });
            if (meal.likedBy?.includes(email)) {
                return res.status(400).send({ message: "Already liked" });
            }

            const result = await mealsCollection.updateOne(
                { _id: new ObjectId(id) },
                {
                    $inc: { likes: 1 },
                    $addToSet: { likedBy: email }
                }
            );
            res.send(result);
        });

        app.patch('/meals/rate/:id', async (req, res) => {
            const mealId = req.params.id;
            const { rating, userEmail } = req.body;

            const collection = client.db("hostelease_user").collection("meals");

            const meal = await collection.findOne({ _id: new ObjectId(mealId) });
            if (!meal) {
                return res.status(404).send({ message: "Meal not found" });
            }

            const newRating = (meal.rating * (meal.reviews_count || 0) + rating) / ((meal.reviews_count || 0) + 1);

            const result = await collection.updateOne(
                { _id: new ObjectId(mealId) },
                {
                    $set: { rating: newRating },
                    $inc: { reviews_count: 1 }
                }
            );

            res.send(result);
        });

        // Send a ping to confirm a successful connection
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
        // await client.close();
    }
}
run().catch(console.dir);


app.get('/', (req, res) => {
    res.send('HostelEase server is running!');
});

app.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
});
