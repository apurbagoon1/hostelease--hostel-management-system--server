const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

dotenv.config();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const app = express();
const port = process.env.PORT || 5000;

app.use(
    cors({
        origin: ['http://localhost:5173',
            'https://hostelease-d8bc6.web.app',
            'https://hostelease-d8bc6.firebaseapp.com'
        ],
        credentials: true,
    })
);

app.use(express.json());
app.use(cookieParser());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.zmvt0nb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

function createToken(user) {
    return jwt.sign(user, process.env.JWT_SECRET, {
        expiresIn: '7d'
    });
}

function verifyToken(req, res, next) {
    const token = req.cookies.token;

    if (!token) return res.status(401).send({ message: 'Unauthorized' });

    jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
        if (err) return res.status(403).send({ message: 'Forbidden' });

        req.user = decoded;
        next();
    });
}


async function run() {
    try {
        // await client.connect();

        const db = client.db("hostelease_user");
        const usersCollection = db.collection("users");
        const mealsCollection = db.collection("meals");
        const paymentsCollection = db.collection("payments");
        const requestsCollection = db.collection("meal_requests");
        const reviewsCollection = db.collection("reviews");
        const upcomingMealsCollection = db.collection("upcomingMeals");

        //========
        // JWT
        //========
        app.post('/jwt', (req, res) => {
            const user = req.body;
            const token = createToken(user);

            res.cookie('token', token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === "production",
                sameSite: process.env.NODE_ENV === "production" ? "none" : "strict", 
                maxAge: 7 * 24 * 60 * 60 * 1000
            });

            res.send({ success: true });
        });

        app.post('/logout', (req, res) => {
            res.clearCookie('token', {
                httpOnly: true,
                secure: process.env.NODE_ENV === "production",
                sameSite: process.env.NODE_ENV === "production" ? "none" : "strict",
            });
            res.send({ message: 'Logged out successfully' });
        });

        // ==========
        // USERS
        // ==========
        app.post('/users', async (req, res) => {
            const user = req.body;
            const result = await usersCollection.insertOne(user);
            res.send(result);
        });

        app.get('/users', verifyToken, async (req, res) => {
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

        app.get('/users/:email', verifyToken, async (req, res) => {
            const email = req.params.email;
            const user = await usersCollection.findOne({ email });
            res.send(user || {});
        });

        app.patch('/users/admin/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            const result = await usersCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: { role: 'admin' } }
            );
            res.send(result);
        });

        // ====================
        // PAYMENTS & BADGES
        // ====================
        app.post('/create-payment-intent', verifyToken, async (req, res) => {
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
        });

        app.post('/payments', verifyToken, async (req, res) => {
            const { userEmail, package, amount, transactionId } = req.body;
            await paymentsCollection.insertOne({
                userEmail, package, amount, transactionId, date: new Date()
            });

            await usersCollection.updateOne(
                { email: userEmail },
                { $set: { badge: package } },
                { upsert: true }
            );
            res.send({ message: "Payment recorded & badge updated." });
        });

        app.get('/payments', verifyToken, async (req, res) => {
            try {
                const userEmail = req.query.email;

                let query = {};
                if (userEmail) {
                    query = { userEmail };
                }

                const payments = await paymentsCollection.find(query).toArray();
                res.send(payments);
            } catch (err) {
                console.error("Failed to fetch payments:", err);
                res.status(500).send({ message: "Failed to fetch payments" });
            }
        });

        // =========
        // MEALS
        // =========
        app.post('/meals', async (req, res) => {
            const meal = req.body;
            await mealsCollection.insertOne(meal);
            res.send({ success: true, message: "Meal added successfully" });
        });

        app.get('/meals', async (req, res) => {
            const search = req.query.search || "";
            const categories = req.query.categories ? req.query.categories.split(",") : [];
            const sort = req.query.sort;

            const query = {};
            if (search) {
                query.title = { $regex: search, $options: "i" };
            }
            if (categories.length && !categories.includes("All")) {
                query.category = { $in: categories };
            }

            const sortQuery = {};
            if (sort === "asc") {
                sortQuery.price = 1;
            } else if (sort === "desc") {
                sortQuery.price = -1;
            } else if (sort === "likes") {
                sortQuery.likes = -1;
            } else if (sort === "reviews") {
                sortQuery.reviews_count = -1;
            } else {
                sortQuery._id = -1;
            }

            const limit = parseInt(req.query.limit);
            const skip = parseInt(req.query.skip);

            let cursor = mealsCollection.find(query).sort(sortQuery);

            if (!isNaN(limit)) {
                cursor = cursor.limit(limit);
            }
            if (!isNaN(skip)) {
                cursor = cursor.skip(skip);
            }

            const meals = await cursor.toArray();
            res.send(meals);
        });

        app.get('/meals/:id', async (req, res) => {
            const id = req.params.id;
            const meal = await mealsCollection.findOne({ _id: new ObjectId(id) });
            res.send(meal);
        });

        app.get('/admin/meals-count', async (req, res) => {
            const email = req.query.email;
            if (!email) {
                return res.status(400).json({ error: "Email query param required." });
            }

            try {
                const count = await mealsCollection.countDocuments({ distributor_email: email });
                res.send({ count });
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Server error" });
            }
        });

        app.patch('/meals/like/:id', async (req, res) => {
            const id = req.params.id;
            const email = req.body.email;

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

            const meal = await mealsCollection.findOne({ _id: new ObjectId(mealId) });
            if (!meal) return res.status(404).send({ message: "Meal not found" });

            if (meal.ratedBy && meal.ratedBy.includes(userEmail)) {
                return res.status(400).send({ message: "You already rated this meal" });
            }

            const existingCount = meal.rating_count || 0;
            const existingTotal = (meal.rating || 0) * existingCount;
            const newRatingCount = existingCount + 1;
            const newAvgRating = (existingTotal + rating) / newRatingCount;

            const result = await mealsCollection.updateOne(
                { _id: new ObjectId(mealId) },
                {
                    $set: {
                        rating: newAvgRating,
                        rating_count: newRatingCount
                    },
                    $push: {
                        ratedBy: userEmail
                    }
                }
            );

            res.send({ message: "Rating submitted", result });
        });

        app.patch('/meals/:id', async (req, res) => {
            const id = req.params.id;
            const updates = req.body;
            try {
                const result = await mealsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: updates }
                );
                if (result.matchedCount === 0) {
                    return res.status(404).send({ error: "Meal not found" });
                }
                res.send({ success: true });
            } catch (err) {
                console.error(err);
                res.status(500).send({ error: "Server error" });
            }
        });

        app.delete('/meals/:id', async (req, res) => {
            const id = req.params.id;

            try {
                const result = await mealsCollection.deleteOne({ _id: new ObjectId(id) });
                if (result.deletedCount === 1) {
                    res.send({ success: true });
                } else {
                    res.status(404).send({ error: "Meal not found" });
                }
            } catch (err) {
                console.error(err);
                res.status(500).send({ error: "Server error" });
            }
        });

        // ======================
        // UPCOMING MEALS
        // =====================
        app.post('/upcoming-meals', async (req, res) => {
            const meal = req.body;
            await upcomingMealsCollection.insertOne(meal);
            res.send({ success: true, message: "Upcoming meal added successfully" });
        });

        app.get('/upcoming-meals', async (req, res) => {
            const meals = await upcomingMealsCollection.find().sort({ likes: -1 }).toArray();
            res.send(meals);
        });

        app.patch('/upcoming-meals/publish/:id', async (req, res) => {
            const id = req.params.id;
            const meal = await upcomingMealsCollection.findOne({ _id: new ObjectId(id) });

            if (!meal) return res.status(404).send({ message: "Meal not found" });

            await mealsCollection.insertOne({
                ...meal,
                post_time: new Date()
            });

            await upcomingMealsCollection.deleteOne({ _id: new ObjectId(id) });

            res.send({ message: "Meal published to main collection" });
        });

        app.patch('/upcoming-meals/like/:id', async (req, res) => {
            const id = req.params.id;
            const email = req.body.email;

            const meal = await upcomingMealsCollection.findOne({ _id: new ObjectId(id) });

            if (!meal) return res.status(404).send({ message: "Meal not found" });

            if (meal.likedBy?.includes(email)) {
                return res.status(400).send({ message: "You already liked this meal" });
            }

            const newLikes = (meal.likes || 0) + 1;

            await upcomingMealsCollection.updateOne(
                { _id: new ObjectId(id) },
                {
                    $inc: { likes: 1 },
                    $addToSet: { likedBy: email }
                }
            );

            if (newLikes >= 10) {
                await mealsCollection.insertOne({
                    ...meal,
                    likes: newLikes,
                    post_time: new Date()
                });

                await upcomingMealsCollection.deleteOne({ _id: new ObjectId(id) });

                return res.send({ message: "Meal auto published to main collection." });
            }

            res.send({ message: "Liked successfully." });
        });

        // ===============
        // REQUESTS
        // ===============
        app.post('/meal-requests', verifyToken, async (req, res) => {
            const request = req.body;
            const result = await requestsCollection.insertOne(request);
            res.send(result);
        });

        app.get('/meal-requests', verifyToken, async (req, res) => {
            try {
                const search = req.query.search || "";
                let query = {};
                if (search) {
                    query = {
                        $or: [
                            { userName: { $regex: search, $options: "i" } },
                            { userEmail: { $regex: search, $options: "i" } }
                        ]
                    };
                }

                const requests = await requestsCollection.find(query).toArray();
                res.send(requests);
            } catch (err) {
                console.error("Failed to fetch requests:", err);
                res.status(500).send({ message: "Failed to fetch requests" });
            }
        });

        app.patch('/meal-requests/:id/serve', verifyToken, async (req, res) => {
            const id = req.params.id;
            try {
                const result = await requestsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status: "delivered" } }
                );
                res.send(result);
            } catch (err) {
                console.error("Failed to update status:", err);
                res.status(500).send({ message: "Failed to update status" });
            }
        });

        app.delete('/meal-requests/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            const result = await requestsCollection.deleteOne({ _id: new ObjectId(id) });
            res.send(result);
        });

        // =====================
        // REVIEWS 
        // =====================

        app.post('/reviews', verifyToken, async (req, res) => {
            const review = req.body;

            const meal = await mealsCollection.findOne({ _id: new ObjectId(review.mealId) });

            if (meal) {
                review.mealTitle = meal.title;
                review.likes = meal.likes;
            }

            await mealsCollection.updateOne(
                { _id: new ObjectId(review.mealId) },
                { $inc: { reviews_count: 1 } }
            );

            const updatedMeal = await mealsCollection.findOne(
                { _id: new ObjectId(review.mealId) },
                { projection: { reviews_count: 1 } }
            );

            review.reviews_count = updatedMeal?.reviews_count || 1;

            const result = await reviewsCollection.insertOne(review);

            res.send({
                success: true,
                insertedId: result.insertedId,
                review
            });
        });


        app.get('/reviews', verifyToken, async (req, res) => {
            try {
                const reviews = await reviewsCollection.find().toArray();
                res.send(reviews);
            } catch (err) {
                console.error("Failed to fetch reviews:", err);
                res.status(500).send({ message: "Failed to fetch reviews" });
            }
        });

        app.get('/reviews/:mealId', async (req, res) => {
            const mealId = req.params.mealId;
            const reviews = await reviewsCollection.find({ mealId }).toArray();
            res.send(reviews);
        });

        app.patch('/reviews/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            const { content } = req.body;

            try {
                const result = await reviewsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { content } }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).send({ message: "Review not found" });
                }

                res.send({ message: "Review updated successfully" });
            } catch (err) {
                console.error("Failed to update review:", err);
                res.status(500).send({ message: "Failed to update review" });
            }
        });

        app.delete('/reviews/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            try {
                const result = await reviewsCollection.deleteOne({ _id: new ObjectId(id) });
                if (result.deletedCount === 0) {
                    return res.status(404).send({ message: "Review not found" });
                }
                res.send({ message: "Review deleted successfully" });
            } catch (err) {
                console.error("Failed to delete review:", err);
                res.status(500).send({ message: "Failed to delete review" });
            }
        });

        // await client.db("admin").command({ ping: 1 });
        // console.log("Connected to MongoDB!");
    } finally {
        // await client.close();
    }
}
run().catch(console.dir);

app.get('/', (req, res) => {
    res.send('HostelEase server is running!');
});

app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
});
