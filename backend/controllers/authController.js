const User = require('../models/User');
const { generateToken } = require('../middleware/auth');
const crypto = require('crypto');
const { sendPasswordResetEmail } = require('../utils/email');
const logger = require('../utils/logger');

const register = async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) return res.status(400).json({ success: false, message: 'All fields are required' });

        const userExists = await User.findOne({ email });
        if (userExists) {
            return res.status(400).json({ success: false, message: 'User already exists' });
        }

        const user = await User.create({ name, email, password });

        res.status(201).json({
            success: true,
            message: 'Account created.',
            data: {
                _id: user._id,
                name: user.name,
                email: user.email,
                isEmailVerified: user.isEmailVerified,
                token: generateToken(user._id)
            }
        });
    }
    catch (error) {
        console.error('Register Error', error);
        res.status(500).json({ success: false, message: 'Server error during registration' });
    }
}

const login = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) return res.status(400).json({ success: false, message: 'All fields are required' });

        const user = await User.findOne({ email }).select('+password');
        if (!user) return res.status(401).json({
            success: false,
            message: 'Invalid credentials'
        });

        const isPasswordCorrect = await user.comparePassword(password);

        if (!isPasswordCorrect) return res.status(401).json({
            success: false,
            message: 'Invalid credentials'
        });

        res.status(200).json({
            success: true,
            data: {
                _id: user._id,
                name: user.name,
                email: user.email,
                isEmailVerified: user.isEmailVerified,
                token: generateToken(user._id)
            }
        });
    }
    catch (error) {
        console.error('Login Error', error);
        res.status(500).json({ success: false, message: 'Server error during login' });
    }
}

const getMe = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        res.status(200).json({ success: true, data: user });
    }
    catch (error) {
        console.error('Get User Error', error);
        res.status(500).json({ success: false, message: 'Server error getting user' });
    }
}

// Request password reset
const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;

        const user = await User.findOne({ email });
        if (user) {
            const resetToken = user.generatePasswordResetToken();
            await user.save({ validateBeforeSave: false });
            const delivery = await sendPasswordResetEmail(user.email, resetToken, user.name);
            if (!delivery.success) {
                logger.error('Password reset email delivery failed', {
                    userId: user._id,
                    reason: delivery.error
                });
            }
        }

        res.status(200).json({
            success: true,
            message: 'If your email is registered, check your inbox for a reset link.'
        });
    }
    catch (error) {
        console.error('Forgot Password Error', error);
        res.status(500).json({ success: false, message: 'Server error processing request' });
    }
};

// Reset password
const resetPassword = async (req, res) => {
    try {
        const { token } = req.params;
        const { password } = req.body;

        if (!password || password.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Password must be at least 6 characters'
            });
        }

        // Hash the token from URL
        const hashedToken = crypto
            .createHash('sha256')
            .update(token)
            .digest('hex');

        // Find user with valid token
        const user = await User.findOne({
            passwordResetToken: hashedToken,
            passwordResetExpires: { $gt: Date.now() }
        }).select('+password');

        if (!user) {
            return res.status(400).json({
                success: false,
                message: 'Invalid or expired reset token'
            });
        }

        // Update password
        user.password = password;
        user.passwordResetToken = undefined;
        user.passwordResetExpires = undefined;
        await user.save();

        res.status(200).json({
            success: true,
            message: 'Password reset successful! You can now login with your new password.'
        });
    }
    catch (error) {
        console.error('Reset Password Error', error);
        res.status(500).json({ success: false, message: 'Server error resetting password' });
    }
};

module.exports = {
    register,
    login,
    getMe,
    forgotPassword,
    resetPassword
}
